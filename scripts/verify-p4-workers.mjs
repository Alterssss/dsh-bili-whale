import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {createAffectWorker,createAffectSend} from '../lib/affect-worker.js'
import {createFormationWorker} from '../lib/formation-worker.js'
import {createSchedulerHealth,readSchedulerHealth,schedulerHealthFor} from '../lib/scheduler-health.js'
import {lifeStore} from '../tools/lib/life-runtime.mjs'

const config={self:{mid:'100'},owner:{mid:'200'},life:{draftMode:'direct',corpusEnabled:false}}
async function verifyFailure(uncertain){
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'whale-affect-health-'))
  const health=createSchedulerHealth(home)
  try{
    const life=lifeStore(config,{dshHome:home,fullConfig:()=>config})
    const plan={id:'plan',status:'claimed',topic:{summary:'水面的反光',sources:[]}}
    const text='水面的反光会随着视角变化'
    const store={...life,
      claimAffectInitiative:()=>life.tx(s=>{s.affect.pendingInitiative=plan;return plan}),
      readyAffectPlan:(_,draftId)=>life.tx(s=>{s.affect.pendingInitiative.draftId=draftId}),
    }
    const calls=[]
    const worker=createAffectWorker({store:()=>store,config:()=>config,
      complete:async({stage})=>{
        if(stage==='generate')return JSON.stringify({action:'send',text})
        assert.equal(stage,'coverage-check')
        return JSON.stringify({covered:true,quote:text})
      },
      send:createAffectSend(async args=>{
        calls.push(args.at(-1))
        if(!uncertain)return {ok:false,code:4}
        if(args.at(-1)==='--dry')return {ok:true}
        await life.tx(s=>{
          const p=s.affect.pendingInitiative
          p.operationId='op'
          s.pending.op={operationId:'op',draftId:p.draftId,phase:'dispatching'}
        })
        return {ok:false,code:1}
      }),
    })
    const code=uncertain?'AFFECT_SEND_UNCONFIRMED':'AFFECT_SEND_PREFLIGHT_FAILED'
    const result=await worker.tick()
    assert.equal(result.code,code,JSON.stringify(result))
    assert.deepEqual(calls,uncertain?['--dry','--go']:['--dry'])
    const entry=readSchedulerHealth(home).recent.at(-1)
    assert.deepEqual([entry.kind,entry.reason,entry.stage,entry.code],['affect','failed','send',code])
    assert.equal(entry.details.exitCode,uncertain?1:4)
    const s=life.read()
    assert.ok(s.affect.recentChanges.some(c=>c.stage==='send'&&c.code===code))
    const draft=s.drafts.find(d=>d.id===s.affect.pendingInitiative.draftId)
    if(uncertain){
      assert.equal(s.affect.pendingInitiative.status,'uncertain')
      assert.equal(s.pending.op.draftId,draft.id)
      assert.equal(draft.status,'pending')
    }else{
      assert.equal(draft.status,'discarded')
      assert.equal(draft.reason,code)
    }
  }finally{
    health.stop()
    assert.equal(schedulerHealthFor(home),undefined)
    fs.rmSync(home,{recursive:true,force:true})
  }
}
await verifyFailure(false)
await verifyFailure(true)
console.log('PASS affect health, discarded reason, recentChanges, and uncertain dispatch')
for(const stage of ['extract','review']){
  const job={stage,jobId:'job',token:'fixture'}
  const store={read:()=>({settings:{}}),maintainCognition:()=>{},claimReview:()=>stage==='review'?job:null,
    planFormation:()=>job,commitFormation:()=>({}),submitFormation:()=>({})}
  const worker=createFormationWorker({store:()=>store,config:()=>config,complete:async({maxTokens,prompt})=>{
    assert.equal(maxTokens,stage==='extract'?16000:20000)
    assert.match(prompt,/合法 JSON 对象/)
    return '{}'
  }})
  const result=await worker.tick()
  assert.equal(result.status,stage==='extract'?'review_pending':'committed',JSON.stringify(result))
}
console.log('PASS first extract and review token budgets')
