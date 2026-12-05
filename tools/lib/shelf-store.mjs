import fs from 'node:fs'
import path from 'node:path'
import {createHash, randomUUID} from 'node:crypto'
import {setTimeout as delay} from 'node:timers/promises'
import {atomicWriteJson, readTextWithRetry} from './life-persistence.mjs'
import {acquireProcessLock} from './process-lock.mjs'
import {assertScene, publicScene} from './memory-scope.mjs'

const capacities = {frame:100, appointment:4, pocket:3, haunt:8}
const fields = {
  frame:['assetId','bv','p','timeSec','why'], appointment:['dueAt','target','note','status'],
  pocket:['phrase','source','why','expiresAt','status'], haunt:['target','note'],
}
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const day = at => new Date(at + 8 * 3600000).toISOString().slice(0,10)
const terminal = new Set(['completed','cancelled','abandoned','removed','expired'])
function string(value, max=256) {
  if(typeof value!=='string' || !value.trim() || value.length>max) throw Error('窗台字段无效或超长')
  return value
}
function normalize(input) {
  const {kind, scope, data, expectedVersion=0} = input
  if(!Object.hasOwn(fields,kind) || !['public','private'].includes(scope)) throw Error('未知窗台类型或范围')
  if(!Number.isSafeInteger(expectedVersion)||expectedVersion<0) throw Error('无效物件版本')
  const value={}
  for(const k of fields[kind]){
    const v=data?.[k]
    if(['p','timeSec','dueAt','expiresAt'].includes(k)){
      if(!Number.isFinite(v)||v<0||(k==='p'&&(!Number.isSafeInteger(v)||v<1)))throw Error('窗台数值无效')
      value[k]=v
    } else value[k]=string(v,512)
  }
  const refs=input.sourceRefs??[]
  if(!Array.isArray(refs)||refs.length>16)throw Error('窗台来源过多')
  return {itemId:string(input.itemId),opId:string(input.opId),expectedVersion,kind,scope,data:value,
    sourceRefs:refs.map(ref=>string(ref)),...(input.requestId?{requestId:string(input.requestId)}:{}),
    ...(input.receiptRef?{receiptRef:string(input.receiptRef)}:{})}
}
const active=(e,at)=>!terminal.has(e.data.status) && !(e.kind==='pocket' && e.data.expiresAt<=at)
function apply(view,event) {
  view.items=view.items.filter(e=>e.itemId!==event.itemId && active(e,event.at))
  if(active(event,event.at)){
    const same=view.items.filter(e=>e.kind===event.kind)
    if(same.length>=capacities[event.kind])view.items=view.items.filter(e=>e!==same[0])
    view.items.push(event)
  }
  view.seq=event.seq
}
function json(file){return JSON.parse(readTextWithRetry(file))}
function list(dir){
  try{return fs.readdirSync(dir).filter(n=>/^\d{12}-\d{4}-\d\d-\d\d\.json$/.test(n)).sort()}
  catch(e){if(e.code==='ENOENT')return [];throw e}
}
// baseDir is the caller's data root. Identity is part of the directory even for standalone callers.
export function createShelfStore({baseDir,account,owner,now=Date.now}){
  const identity=[account,owner].map(v=>string(String(v??'').trim()))
  const dir=path.join(baseDir,'shelf',hash(identity)),segments=path.join(dir,'segments')
  const cache=path.join(dir,'view.json')
  function materialize(names){
    let view
    try{view=json(cache)}catch(e){if(e.code!=='ENOENT'&&!(e instanceof SyntaxError))throw e}
    if(!view || view.schema!==1 || !Number.isSafeInteger(view.seq) || !Array.isArray(view.items) || !names.includes(view.segment))
      view={schema:1,seq:0,items:[],segment:null}
    for(const name of names){
      if(view.segment && name<view.segment)continue
      for(const event of json(path.join(segments,name))){
        if(event.seq<=view.seq)continue
        if(event.seq!==view.seq+1)throw Error('窗台事件段不连续')
        apply(view,event)
      }
      view.segment=name
    }
    return view
  }
  function readView({scene='private-reply',at=now()}={}){
    assertScene(scene)
    const view=materialize(list(segments))
    return {schema:1,items:view.items.filter(e=>active(e,at)&&(!publicScene(scene)||e.scope==='public'))}
  }
  async function append(input){
    const op=normalize(input)
    let release
    for(let i=0;!release;i++){
      try{release=await acquireProcessLock(cache)}catch(e){if(i>=39)throw e;await delay(25)}
    }
    try{
      const names=list(segments)
      let latest
      for(const name of [...names].reverse()){
        for(const e of json(path.join(segments,name)).reverse()){
          if(e.opId===op.opId){
            if(e.opHash!==hash(op))throw Error('窗台 opId 已用于不同操作')
            return e
          }
          if(!latest && e.itemId===op.itemId)latest=e
        }
      }
      if(op.expectedVersion!==(latest?.itemVersion??0))throw Error('窗台物件版本冲突')
      if(latest && (latest.kind!==op.kind || latest.scope!==op.scope))throw Error('物件类型或场景不能变更')
      const view=materialize(names),at=now()
      if(op.kind==='appointment' && active(op,at) && !view.items.some(e=>e.itemId===op.itemId)
        && view.items.filter(e=>e.kind==='appointment'&&active(e,at)).length>=capacities.appointment)throw Error('预约槽位已满')
      const {expectedVersion,...body}=op
      const event={...body,eventId:randomUUID(),itemVersion:expectedVersion+1,seq:view.seq+1,at,opHash:hash(op)}
      let name=names.at(-1),rows=[]
      if(name?.endsWith('-'+day(at)+'.json')) rows=json(path.join(segments,name))
      if(!rows.length || rows.length>=32){name=String(event.seq).padStart(12,'0')+'-'+day(at)+'.json';rows=[]}
      atomicWriteJson(path.join(segments,name),[...rows,event])
      apply(view,event);view.segment=name
      atomicWriteJson(cache,view)
      return event
    }finally{await release()}
  }
  function history({scene='private-reply',before=Infinity,limit=50}={}){
    assertScene(scene)
    if(!Number.isInteger(limit)||limit<1||limit>100)throw Error('无效窗台分页大小')
    const events=[]
    for(const name of list(segments).reverse())for(const e of json(path.join(segments,name)).reverse()){
      if(e.seq<before && (!publicScene(scene)||e.scope==='public'))events.push(e)
      if(events.length===limit)return events
    }
    return events
  }
  function recordContext(taskId,scene,contextId,refs){
    atomicWriteJson(path.join(dir,'deliveries',hash([taskId,scene])+'.json'),{taskId,scene,contextId,refs})
  }
  return {dir,append,readView,history,recordContext}
}
