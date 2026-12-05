import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {compileContextBase,digest,indexedOldSelf,refreshEvolutionIndex} from '../tools/lib/memory-context.mjs'
import {createLifeStore} from '../tools/lib/life-store.mjs'
import {createFormationWorker} from '../lib/formation-worker.js'

const home=fs.mkdtempSync(path.join(os.tmpdir(),'old-self-'))
const old={id:'m',active:true,visibility:'public',type:'fact',text:'镜头很冷',version:1,sourceIds:['v1'],scope:{scenes:['public-comment','private-reply']}}
const current={...old,text:'镜头很温暖',version:2,baseId:'m',baseVersion:1,counterEvidenceIds:['reply']}
const formed={id:'formed1',at:100,kind:'memory-formed',target:'m',data:{memory:old}}
const evidence={id:'reply',kind:'observed',at:200,text:'暖光打在墙上',visibility:'public'}
const state={settings:{},memories:[current],archives:[],events:[formed,evidence],cognition:{deletedIds:[]}}
const render=(extra={})=>compileContextBase(state,{scene:'public-comment',recent:0,oldSelfLookup:indexedOldSelf(home,state),...extra})
const lines=s=>s.segments.filter(r=>r.kind==='evolution')
try{
  const projected=render()
  assert.match(lines(projected)[0].text,/曾觉得「镜头很冷」.*暖光打在墙上.*现在觉得「镜头很温暖」/)
    assert.deepEqual(lines(projected)[0].refs,[{id:'m',version:2}])
  assert.ok(!projected.segments.find(r=>r.kind==='recall').text.includes(old.text))
  assert.ok(Array.from(lines(projected)[0].text).length+1<=90)
  for(const id of ['m2','m3']){
    state.memories.push({...current,id,baseId:id})
    state.events.push({...formed,id:'old-'+id,data:{memory:{...old,id}}})
  }
  const multiple=render()
  assert.equal(lines(multiple).length,2)
  assert.ok(multiple.omitted.some(o=>o.reason==='evolution-budget'))
  assert.ok(lines(multiple).reduce((n,l)=>n+Array.from(l.text).length+1,0)<=180)
  state.memories.splice(1);state.events.splice(2)
  old.recallEnabled=false;assert.equal(lines(render()).length,0);delete old.recallEnabled
  state.events.push({kind:'memory-revoked',target:'m',at:150});assert.equal(lines(render()).length,0);state.events.pop()
  evidence.visibility='private'
  assert.ok(!lines(render())[0].text.includes(evidence.text))
  evidence.visibility='public';evidence.withdrawn=true
  assert.ok(!lines(render())[0].text.includes(evidence.text));delete evidence.withdrawn
  state.cognition.deletedIds=['reply']
  assert.ok(!lines(render())[0].text.includes(evidence.text))
  state.cognition.deletedIds=['v1']
  assert.equal(lines(render()).length,0)
  state.cognition.deletedIds=[]
  old.scope.scenes=['private-reply'];assert.equal(lines(render()).length,0)
  old.scope.scenes=['public-comment','private-reply']
  const tight=render({limit:600})
  assert.equal(lines(tight).length,0)
  assert.ok(tight.omitted.some(o=>o.reason==='evolution-budget'))
  assert.equal(tight.budget.used,Array.from(tight.text).length)
  fs.mkdirSync(path.join(home,'archive'))
  const name='events-fixture.json',file=path.join(home,'archive',name)
  const raw=JSON.stringify({events:[formed]})
  fs.writeFileSync(file,raw);state.archives=[{name,digest:digest(raw)}];state.events=[evidence]
  assert.equal(lines(render()).length,0)
  refreshEvolutionIndex(state,home)
  const read=fs.readFileSync
  fs.readFileSync=(f,...args)=>{assert.notEqual(f,file,'delivery scanned a cold archive');return read(f,...args)}
  try{assert.match(lines(render())[0].text,/镜头很冷/)}finally{fs.readFileSync=read}
  fs.unlinkSync(file)
  assert.equal(lines(render()).length,0)
  console.log('PASS exact prior version, historical labeling, deleted/private evidence, archive rebuild/missing file and budgets')

  let at=Date.now()
  const cfg={self:{mid:'1'},owner:{mid:'2'},life:{affect:{enabled:false}}}
  const store=createLifeStore({dshHome:home,account:'1',owner:'2',config:cfg.life,now:()=>at})
  await store.tx(s=>{
    s.events.push({id:'in',seq:++s.cognition.seq,at,kind:'received',verifiedRole:'owner',channel:'dm',text:'问'.repeat(600),taskId:'round',origin:'owner'})
    s.events.push({id:'out',seq:++s.cognition.seq,at,kind:'sent',channel:'bili-dm',text:'答'.repeat(1200),taskId:'round',origin:'tool',phase:'apiAccepted',receipt:'r'})
  })
  at+=360000
  const attempts=[]
  const worker=createFormationWorker({store:()=>store,config:()=>cfg,now:()=>at,complete:async call=>{
    attempts.push(call)
    assert.equal(call.maxTokens,16000)
    if(attempts.length===1)throw Object.assign(Error('length'),{code:'FORMATION_FINISH_INVALID',
      details:{kind:'length',reasoningBytes:51000,usage:{outputTokens:404}}})
    return '{"candidates":[],"relations":[],"summary":"完成"}'
  }})
  const first=await worker.tick({preferFresh:true})
  assert.equal(first.code,'FORMATION_FINISH_INVALID',JSON.stringify(first))
  const details=store.learningStatus().history.at(-1).details
  assert.equal(details.groups,1);assert.equal(details.stage,'extract')
  assert.equal(details.inputBytes,Buffer.byteLength(attempts[0].prompt))
  assert.equal(details.finishReason,'length');assert.equal(details.outputTokens,404)
  assert.equal(details.reasoningBytes,51000);assert.equal(details.reasoningTokens,'unknown')
  at+=61000
  await worker.tick()
  const [before,after]=attempts.map(c=>c.job.input.events)
  assert.deepEqual(after.map(e=>[e.id,e.seq,e.backgroundOf]),before.map(e=>[e.id,e.seq,e.backgroundOf]))
  assert.ok(after.find(e=>e.backgroundOf).text.length<before.find(e=>e.backgroundOf).text.length)
  for(const [i,e] of after.entries()){
    if(e.backgroundOf)assert.equal(e.text,before[i].text.slice(e.evidenceRange.start,e.evidenceRange.end))
    else assert.deepEqual(e,before[i])
  }
  console.log('PASS single-round shorter excerpts, stable positions/IDs/sequence and measured retry diagnostics')
}finally{fs.rmSync(home,{recursive:true,force:true})}
