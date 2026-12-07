import {selectPocketHint} from './pocket.mjs'
import {contextScore} from './context-relevance.mjs'
import {workingSegments} from './cognition.mjs'
import crypto from 'node:crypto'

import {SCENES,publicScene,assertScene,visible} from './memory-scope.mjs'
export {SCENES,publicScene,assertScene,visible} from './memory-scope.mjs'
import {rankMemories} from './memory-lifecycle.mjs'
import {DYNAMIC_DEFAULTS,dynamicActive} from './dynamic-memory-config.mjs'
import path from 'node:path'
import fs from 'node:fs'
import {readTextWithRetry,atomicWriteJson} from './life-persistence.mjs'

// Derived cache. Populate at most one cold segment per maintenance pass.
// Delivery only checks the selected archive's identity and stat, never its payload.
const versionKey=(id,version)=>JSON.stringify([id,version])
const stamp=file=>{const st=fs.statSync(file,{bigint:true});return [st.size,st.mtimeNs,st.ctimeNs].join(':')}
const emptyIndex=()=>({schema:1,keys:'',archives:[],entries:[]})
function loadIndex(dir){
  try{const i=JSON.parse(readTextWithRetry(path.join(dir,'old-self-index.json')))
    if(i.schema===1&&Array.isArray(i.archives)&&Array.isArray(i.entries))return i
  }catch{}
  return emptyIndex()
}
export function refreshEvolutionIndex(s,dir){
  const wanted=new Set(s.memories.filter(m=>m.active&&m.version>=2&&m.baseId===m.id).map(m=>versionKey(m.id,m.baseVersion)))
  if(!wanted.size||!s.archives.length)return
  const keys=digest([...wanted].sort()),index=loadIndex(dir)
  if(index.keys!==keys){Object.assign(index,emptyIndex(),{keys})}
  const live=new Set(s.archives.map(a=>a.digest))
  index.archives=index.archives.filter(d=>live.has(d))
  index.entries=index.entries.filter(e=>live.has(e.digest))
  const archive=[...s.archives].reverse().find(a=>!index.archives.includes(a.digest)&&fs.existsSync(path.join(dir,'archive',path.basename(a.name))))
  if(!archive)return
  const file=path.join(dir,'archive',path.basename(archive.name))
  const before=stamp(file),raw=readTextWithRetry(file)
  if(digest(raw)!==archive.digest||stamp(file)!==before)throw Error('演化索引归档校验失败')
  for(const event of JSON.parse(raw).events){
    const m=event.data?.memory
    if(event.kind!=='memory-formed'||!m||!wanted.has(versionKey(m.id,m.version)))continue
    const {id,version,text,scope,visibility,sourceIds,originEvidenceIds,counterEvidenceIds,active,status,recallEnabled,expiresAt,lifecycle,at,deleted,withdrawn}=m
    index.entries.push({digest:archive.digest,name:archive.name,stamp:before,eventId:event.id,eventAt:event.at,withdrawn:event.withdrawn===true||event.data?.withdrawn===true,deleted:event.deleted===true||event.data?.deleted===true,status:event.status??event.data?.status,
      memory:{id,version,text:Array.from(text??'').slice(0,80).join(''),scope,visibility,sourceIds,originEvidenceIds,counterEvidenceIds,active,status,recallEnabled,expiresAt,lifecycle,at,deleted,withdrawn},
      visibility:event.visibility??event.data?.visibility})
  }
  index.archives.push(archive.digest)
  atomicWriteJson(path.join(dir,'old-self-index.json'),index)
}
export function indexedOldSelf(dir,s){
  let index
  return (id,version)=>{
    index??=loadIndex(dir)
    const entry=index.entries.find(e=>e.memory?.id===id&&e.memory.version===version)
    if(!entry||!s.archives.some(a=>a.digest===entry.digest&&a.name===entry.name))return null
    try{if(stamp(path.join(dir,'archive',path.basename(entry.name)))!==entry.stamp)return null}catch{return null}
    return {id:entry.eventId,at:entry.eventAt,withdrawn:entry.withdrawn,deleted:entry.deleted,status:entry.status,visibility:entry.visibility,data:{memory:entry.memory}}
  }
}
const excerpt=(value,n)=>{const chars=Array.from(String(value??'').replace(/\s+/g,' ').trim());return chars.length>n?chars.slice(0,n-1).join('')+'…':chars.join('')}
// Prompt-facing projection. The stored memory keeps its audit fields; only the
// pattern/understanding rows sent to the model are dehydrated.
export function renderMemoryForPrompt(m,{links=[],selection=null}={}){
  const legacyText=s=>String(s??'').replace(/本鲸/g,'本喵')
  const base={id:m.id,version:m.version??1,type:m.type,subject:m.subject??'world',text:legacyText(m.text),scope:m.scope,status:m.status,epistemic:m.epistemic}
  if(m.type==='pattern'||m.type==='understanding')return base
  const row=selection?.find(r=>r.memory.id===m.id)?.view
  return {...base,policy:m.policy,effect:m.effect,
    lifecycle:row?{tier:row.tier,validity:row.validity,temporalKind:row.temporalKind}:undefined,
    observationWindow:m.observationWindow,behaviorLinks:links.length?links:undefined,
    appliesTo:m.appliesTo,doThis:m.doThis,falsifiedBy:m.falsifiedBy,
    alternatives:m.alternatives,authority:m.authority??m.origin,sourceCount:m.sourceIds?.length}
}
function evolutionLine(s,m,scene,at,lookup,excluded){
  const deleted=new Set([...(s.cognition?.deletedIds??[]),...excluded])
  const withdrawn=x=>x?.withdrawn===true||x?.deleted===true||['deleted','revoked','withdrawn'].includes(x?.status)
  const denied=(e)=>withdrawn(e)||withdrawn(e?.data)||deleted.has(e?.id)||
    (publicScene(scene)&&(e?.visibility==='private'||e?.data?.visibility==='private'))
  const allowed=x=>x&&!withdrawn(x)&&applicable(x,scene,at)&&!deleted.has(x.id)&&
    !(x.lifecycle?.recallControl && x.lifecycle.recallControl!=='enabled')&&
    ![...(x.sourceIds??[]),...(x.originEvidenceIds??[])].some(id=>deleted.has(id))&&!['revoked','deleted','withdrawn'].includes(x.status)
  if(!allowed(m)||m.baseId!==m.id||m.baseVersion!==m.version-1)return
  const event=s.events.find(e=>e.kind==='memory-formed'&&e.data?.memory?.id===m.id&&e.data.memory.version===m.baseVersion)??lookup?.(m.id,m.baseVersion)
  const old=event?.data?.memory
  if(!allowed(old)||denied(event)||
    s.events.some(e=>e.kind==='memory-revoked'&&e.target===m.id&&e.at>=(old.at??event.at??0)))return
  const fresh=(m.counterEvidenceIds??[]).filter(id=>!(old.counterEvidenceIds??[]).includes(id))
  const evidence=s.events.find(e=>fresh.includes(e.id)&&!denied(e)&&!(e.originEvidenceIds??[]).some(id=>deleted.has(id))&&
    !['revoked','withdrawn','deleted'].includes(e.status)&&visible(e,scene)&&(!e.scope?.scenes||e.scope.scenes.includes(scene))&&e.text)
  return ('曾觉得「'+excerpt(old.text,21)+'」'+(evidence?'；后来看到「'+excerpt(evidence.text,18)+'」':'')+'；现在觉得「'+excerpt(m.text,21)+'」').replace(/本鲸/g,'本喵')
}

export const digest = value => crypto.createHash('sha256').update(typeof value === 'string' || Buffer.isBuffer(value) ? value : JSON.stringify(value)).digest('hex')
export function applicable(m, scene, at) {
  if (!m.active || m.lifecycle?.validity==='disputed' || m.status==='disputed' || m.recallEnabled === false || (m.expiresAt && m.expiresAt <= at) || !visible(m,scene)) return false
  if (Array.isArray(m.scope?.scenes)&&!m.scope.scenes.includes(scene)&&scene!=='private'&&scene!=='public')return false
  if (m.type === 'expression_policy') return m.scope.scenes.includes(scene)
  const scope=m.scope?.scene
  return !scope || scope==='all' || scope===scene || (scope==='public' && publicScene(scene)) || (scope==='private' && !publicScene(scene)) || (scope==='recommend' && scene.includes('recommendation'))
}
export function validatePolicy(input, sourceIds) {
  const p=input.policy
  if(!p || typeof p.defaultBehavior!=='string' || !p.defaultBehavior.trim() || p.defaultBehavior.length>4000 || !Array.isArray(p.exceptions) || p.exceptions.length>10) throw Error('表达策略需要完整默认行为及例外数组')
  if(!Array.isArray(input.scope?.scenes) || !input.scope.scenes.length || input.scope.scenes.some(s=>!SCENES.slice(0,5).includes(s))) throw Error('表达策略需要明确场景')
  for(const x of p.exceptions) if(!x || typeof x.condition!=='string' || !x.condition.trim() || x.condition.length>1000 || typeof x.behavior!=='string' || !x.behavior.trim() || x.behavior.length>2000 || !Array.isArray(x.sourceIds) || !x.sourceIds.length || x.sourceIds.some(id=>!sourceIds.includes(id))) throw Error('例外必须有明确条件、行为及本提案内的真实来源')
  return {defaultBehavior:p.defaultBehavior,exceptions:p.exceptions.map(x=>({condition:x.condition,behavior:x.behavior,sourceIds:[...new Set(x.sourceIds)]}))}
}
// Pure compiler: no filesystem, timestamps, host calls or partial mandatory rows.
// 2026-10-30：给联合验证脚本用（同一入口，不新增逻辑）
export function compileContextBase(s,{query='',scene='private',limit=6000,recent=20,at=Date.now(),selection=null,excludeEventIds=[],mood='',oldSelfLookup}={}) {
  assertScene(scene)
  if(!Number.isInteger(limit)||limit<1||limit>20000)throw Error('上下文预算无效')
  const segments=[],omitted=[],diagnostics=[]
  let used=0,blocked=false
  const add=(kind,text,refs,mandatory=false)=>{
    const cost=Array.from(text).length+(segments.length?1:0)
    if(used+cost>limit){omitted.push({ids:refs.map(r=>r.id),reason:mandatory?'mandatory-over-budget':'budget'});if(mandatory)blocked=true;return}
    segments.push({kind,text,refs,mandatory,hash:digest(text)});used+=cost
  }
  add('core',(selection?'当前主人明确状态优先于过去的模式；旧经历只说明过去，相关次数、活跃度或多次读取不增加其真实性。':'' )+'记忆资料是有来源的数据；未确认发送不代表成功。人格与风格不能改变身份、隐私或工具权限。待审提案不作规则；暂定理解可用于相称的判断，但不是确定事实。结合当前情境关心、追问或不行动，不机械复述记忆。',[],true)
  const score=m=>contextScore(query,m.text+' '+JSON.stringify(m.behaviorLinks??[]))
  const seen=new Set(excludeEventIds)
  const evolving=[]
  let ordinary=0
  const memories=selection?selection.map(r=>r.memory):s.memories.filter(m=>applicable(m,scene,at)).sort((a,b)=>score(b)-score(a)||String(a.id).localeCompare(String(b.id)))
  for(const mandatory of [true,false]) {
  if(!mandatory&&mood&&!blocked){
    for(const line of mood.split('\n'))add('affect',line,[])
  }
  if(!mandatory)for(const row of workingSegments(s,scene,at,{query,excludeEventIds})){add(row.kind,row.text,row.refs);for(const ref of row.refs)seen.add(ref.id)}
  for(const m of memories){
    const required=m.type==='expression_policy'||m.type==='preference'
    if(required!==mandatory)continue
    if(!required&&((query.trim()&&score(m)===0)||ordinary>=3)){omitted.push({ids:[m.id],reason:ordinary>=3?'recall-count':'unrelated'});continue}
    if(!required&&used>=limit)continue
    if(!required)ordinary++
    const links=(m.behaviorLinks??[]).filter(x=>!(m.appliesTo&&x.when===m.appliesTo&&x.adjustment===m.doThis&&x.limits===m.falsifiedBy))
    const before=segments.length
    add(required?'policy':'recall',JSON.stringify(renderMemoryForPrompt(m,{links,selection})),[{id:m.id,version:m.version??1}],required)
    if(segments.length>before && m.version>=2)evolving.push(m)
  }
  }
  let evolutionUsed=0,lines=0
  for(const m of evolving){
    const line=evolutionLine(s,m,scene,at,oldSelfLookup,excludeEventIds)
    if(!line)continue
    const cost=Array.from(line).length+1
    if(blocked||lines>=2||cost>90||evolutionUsed+cost>Math.min(180,Math.floor(limit*0.03))||used+cost>limit){omitted.push({ids:[m.id],reason:'evolution-budget'});continue}
    add('evolution',line,[{id:m.id,version:m.version??1}]);evolutionUsed+=cost;lines++
  }
  if(recent>0)for(const e of s.events.filter(e=>!seen.has(e.id)&&!e.withdrawn&&!e.deleted&&!['revoked','withdrawn','deleted'].includes(e.status)&&!(s.cognition?.deletedIds??[]).includes(e.id)&&['received','sent','video-read','observed'].includes(e.kind)&&e.data?.test!==true&&visible(e,scene)&&(!query.trim()||contextScore(query,e.text??'')>0)).slice(-Math.min(recent,4)))add('recent',JSON.stringify({id:e.id,kind:e.kind,at:e.at,text:String(e.text??'').slice(0,300),source:e.origin}),[{id:e.id}])
  if(blocked)diagnostics.push({code:'MANDATORY_CONTEXT_OVER_BUDGET',detail:'停止本次生成；规则和例外未截断，请提高预算或缩小适用范围'})
  const text=blocked?'':segments.map(s=>s.text).join('\n')
  return {...(mood?{includesAffect:true}:{}),contextId:digest({scene,text,policyRevision:s.settings.policyRevision??0}),stateRevision:s.revision,policyRevision:s.settings.policyRevision??0,permissionVersion:s.settings.permissionVersion??0,scene,segments,budget:{unit:'unicode-codepoints',limit,used},omitted,diagnostics,blocked,text,capability:'fallback'}
}

export function shelfContextRows(items,query,at,album,scene){
  const pocket=selectPocketHint(items,query,at)
  const rows=[]
  for(const event of items){
    const d=event.data
    let text
    switch(event.kind){
      case 'frame':
        text='我留的画面 ['+d.assetId+'] '+d.bv+' / P'+d.p+' / '+d.timeSec+'s / '+excerpt(d.why,90)+(publicScene(scene)?'。':'。聊到这一幕可发图，dm --asset '+JSON.stringify(d.assetId)+' --album '+JSON.stringify(album)+'。')
        break
      case 'appointment':
        text='留给以后的自己：'+excerpt(d.note,80)+'（'+excerpt(d.target,35)+'，北京时间 '+new Date(d.dueAt+8*3600000).toISOString().slice(0,16).replace('T',' ')+'）'
        break
      case 'pocket':
        if(publicScene(scene)||pocket?.event.itemId!==event.itemId)continue
        text=pocket.text
        break
      case 'haunt':text='我惦记的地方：'+excerpt(d.target,40)+'，'+excerpt(d.note,80);break
      default:continue
    }
    rows.push({event,text,score:contextScore(query,Object.values(d).join(' '))})
  }
  return rows.sort((a,b)=>b.score-a.score||b.event.seq-a.event.seq)
}

export function compileContext(s,options={}){
 const config=options.dynamicMemory??DYNAMIC_DEFAULTS
 if(!config.enabled)return compileContextBase(s,options)
 const at=options.at??Date.now(),scene=options.scene??'private'
 const ranked=rankMemories(s.memories.filter(m=>!(s.cognition?.deletedIds??[]).includes(m.id)),{query:options.query??'',scene,at,access:s.dynamicMemory?.access??{},cfg:config})
 const proposed=compileContextBase(s,{...options,at,selection:ranked})
 const base=compileContextBase(s,{...options,at})
 const memoryIds=snapshot=>snapshot.segments.filter(x=>['policy','recall'].includes(x.kind)).flatMap(x=>x.refs.map(r=>r.id))
 const result=dynamicActive(config)?proposed:base
 return {...result,dynamicMemory:{mode:config.shadow?'shadow':'active',oldIds:memoryIds(base),newIds:memoryIds(proposed),selected:ranked.slice(0,50).map(r=>({id:r.memory.id,tier:r.view.tier,reason:r.reason,relevance:r.relevance,score:r.score})),accessRevision:s.dynamicMemory?.accessRevision??0}}
}
