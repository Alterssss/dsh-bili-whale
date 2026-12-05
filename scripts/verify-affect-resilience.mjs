import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
const home=fs.mkdtempSync(path.join(os.tmpdir(),'whale-resilience-'))
Object.assign(process.env,{HOME:home,USERPROFILE:home,DSH_HOME:home,BILI_WHALE_CONFIG:path.join(home,'config.json')})
const {lifeStore}=await import('../tools/lib/life-runtime.mjs')
const {createAffectWorker, affectFailureDetails}=await import('../lib/affect-worker.js')
  {
    const diag=affectFailureDetails({details:{kind:'max-tokens',reasoningBytes:120,outputBytes:340,maxTokens:4800}},'analysis')
    assert.deepEqual(diag,{kind:'max-tokens',stage:'analysis',finishReason:'max-tokens',reasoningBytes:120,outputBytes:340,maxTokens:4800})
    const missing=affectFailureDetails({code:'AFFECT_FINISH_INVALID'})
    assert.equal(missing.reasoningBytes,'unknown');assert.equal(missing.outputBytes,'unknown');assert.equal(missing.maxTokens,'unknown');assert.equal(missing.finishReason,'unknown')
  }
const config={self:{mid:'1'},owner:{mid:'2'},life:{draftMode:'cat-draft',corpusEnabled:false}}
const fixture=name=>lifeStore(config,{dshHome:path.join(home,name),fullConfig:config})
const text='水面的反光随着视角变化'
try{
  for(const scenario of ['truncated','invalid-json','uncovered']){
    const life=fixture(scenario),calls=[]
    const plan={id:'plan',topic:{summary:text,sources:[]}}
    const store={...life,
      claimAffectInitiative:()=>life.tx(s=>{s.affect.pendingInitiative=plan;return plan}),
      readyAffectPlan:(id,draftId,body)=>life.tx(s=>{
        assert.equal(body,text);s.affect.pendingInitiative.draftId=draftId
      })}
    const worker=createAffectWorker({config:()=>config,store:()=>store,complete:async({stage,maxTokens})=>{
      calls.push(stage)
      if(stage==='generate')return JSON.stringify({action:'send',text})
      if(stage==='edit'){
        assert.equal(maxTokens,8000)
        if(scenario==='invalid-json')return '{'
        throw Object.assign(Error('budget'),{code:'AFFECT_FINISH_INVALID',details:{kind:'max-tokens'}})
      }
      assert.equal(stage,'coverage-check')
      return JSON.stringify({covered:scenario!=='uncovered',quote:scenario==='uncovered'?'':text})
    },send:async({draftId})=>{
      calls.push('send')
      await life.tx(s=>{
        assert.equal(s.drafts.find(d=>d.id===draftId).text,text)
        s.affect.pendingInitiative.status='sent'
      });return {ok:true}
    }})
    const result=await worker.tick()
    assert.equal(result.status,scenario==='uncovered'?'skipped':'sent',JSON.stringify(result))
    assert.deepEqual(calls,scenario==='uncovered'?['generate','edit','coverage-check']:['generate','edit','coverage-check','send'])
  }
  console.log('PASS edit 8000, truncated and malformed edits keep generate text; coverage still required')

  const rename=fs.renameSync
  for(const failures of [3,4]){
    const life=fixture('locked-'+failures)
    let attempts=0
    fs.renameSync=(from,to)=>{
      if(path.basename(to)==='checkpoint.json'&&++attempts<=failures)throw Object.assign(Error('fixture busy'),{code:'EPERM'})
      return rename(from,to)
    }
    try{
      if(failures===3)await life.claimAffectInitiative(config)
      else await assert.rejects(life.claimAffectInitiative(config),{code:'AFFECT_CLAIM_RETRY_EXHAUSTED'})
      assert.equal(attempts,4)
    }finally{fs.renameSync=rename}
    if(failures===3)assert.equal(life.read().revision,1)
    else assert.equal(life.read().revision,0)
  }
  console.log('PASS claim checkpoint rename retries three times without replaying the transaction')
}finally{fs.rmSync(home,{recursive:true,force:true})}
