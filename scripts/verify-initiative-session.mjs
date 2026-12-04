import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const home=fs.mkdtempSync(path.join(os.tmpdir(),'whale-initiative-'))
Object.assign(process.env,{HOME:home,USERPROFILE:home,DSH_HOME:home,BILI_WHALE_CONFIG:path.join(home,'config.json')})
try{
  const {createScopedDelivery}=await import('../lib/scoped-delivery.js')
  const {createInitiativeSession}=await import('../lib/session-delivery.js')
  const {createAffectWorker}=await import('../lib/affect-worker.js')
  const {lifeStore}=await import('../tools/lib/life-runtime.mjs')
  const {readDeliveries}=await import('../lib/delivery-state.js')
  for(const scenario of ['send','preview','skip','uncovered','timeout','resume','host-error','wrong-request','owner-arrival']){
    const dir=path.join(home,scenario)
    let at=Date.parse('2026-12-04T04:00:00Z')
    const full={self:{mid:'101'},owner:{mid:'202'},life:{autonomy:true,corpusEnabled:false},
      chat:{idle:false,followup:false},night:{windows:[{start:'00:00',end:'24:00'}]}}
    const opts={dshHome:dir,now:()=>at,fullConfig:()=>full},life=lifeStore(full,opts)
    const text='字幕里这片水的深浅是用光影画出来的'
    await life.record('video-read',{target:'BV0000000001',text,origin:'video',data:{subtitle:true}})
    at+=120000
    const job=await life.claimAffectJob()
    await life.commitAffectJob(job.id,job.lease,JSON.stringify({moodEffects:[],topicEffects:[],contextHints:[]}))
    await life.tx(({affect:a})=>{
      a.share.value=99.7
      const topic=a.topics[0]
      topic.priority=0.51
      topic.expiresAt=at+3600000
      a.topics.push({...structuredClone(topic),id:'newer',priority:1,expiresAt:at+86400000*2})
      // Residual desire stays high after a previous send. A new owner turn has occurred.
      a.share.armed=false;a.share.lastInitiativeAt=at-24*3600000;a.lastOwnerAt=at-3*3600000
    })
    const ordinary=[]
    const delivery=createScopedDelivery({dshHome:dir,config:()=>full,persona:()=>'',cwd:dir,now:()=>at,
      controller:{create:async()=>({}),prompt:async r=>ordinary.push(r)},
      memoryContext:r=>life.captureContext(r.requestId,'',r.memoryScene,r.sessionId,{sessionRole:r.sessionRole})})
    const ordinaryDm=id=>delivery.send({requestId:id,memoryScene:'private-reply',content:[{type:'text',text:'私聊'}]})
    await ordinaryDm('before')
    let submitted=0,dispatches=0,release,entered
    const started=new Promise(resolve=>{entered=resolve})
    const initiativeSession=createInitiativeSession(delivery,{allowSend:scenario!=='preview',submitDraft:async req=>{
      submitted++
      assert.equal(req.sessionId,ordinary[0].sessionId)
      assert.match(req.content[0].text,/只交一份/)
      assert.match(req.content[0].text,/水的深浅/)
      entered(req.requestId)
      if(scenario==='host-error')throw Object.assign(Error('unconfirmed turn'),{code:'session/not-found'})
      return {result:new Promise(resolve=>{release=()=>resolve({
        sessionId:req.sessionId,requestId:scenario==='wrong-request'?'unrelated':req.requestId,
        action:scenario==='skip'?'skip':'draft',text})})}
    }})
    const factory=()=>createAffectWorker({config:()=>full,store:()=>life,now:()=>at,initiativeSession,
      timeoutMs:scenario==='timeout'?500:5000,
      complete:async({stage})=>{
        assert.equal(stage,'coverage-check')
        return JSON.stringify({covered:scenario!=='uncovered',quote:scenario==='uncovered'?'':text})
      },
      send:async({planId,draftId})=>{
        const request=life.validateAffectPlanRequest(planId,draftId,text,full)
        const token=await life.reserve({...request,share:true})
        await life.dispatch(token,()=>{dispatches++;return {}})
        await life.settle(token,{status:'sent',receipt:'local-only'})
        await life.settle(token,{status:'sent',receipt:'local-only'})
        return {ok:true}
      }})
    if(scenario==='resume'){
      const plan=await life.claimAffectInitiative(full)
      await life.beginAffectSession(plan,full,true)
      const wait=initiativeSession({plan,signal:new AbortController().signal})
      await started;release()
      assert.equal(await life.resolveAffectSession(plan.id,plan.requestId,await wait,full),true)
      const resumed=await factory().tick()
      assert.equal(resumed.status,'sent',JSON.stringify(resumed))
      assert.equal(submitted,1)
      assert.equal(dispatches,1)
      console.log('PASS recovered durable draft without another session turn')
      continue
    }
    const worker=factory(),pending=worker.tick()
    const requestId=await Promise.race([started,pending.then(r=>{throw Error(JSON.stringify(r))})])
    if(scenario==='host-error'){
      assert.equal((await pending).status,'failed')
      at+=24*3600000
      assert.equal((await factory().tick()).status,'idle')
      assert.equal(submitted,1)
      assert.equal(dispatches,0)
      assert.equal(readDeliveries(dir).find(x=>x.requestId===requestId).status,'unconfirmed')
      console.log('PASS ambiguous host failure cannot rotate and resubmit')
      continue
    }
    const p=life.read().affect.pendingInitiative
    assert.notEqual(p.topicId,'newer')
    assert.equal((await worker.tick()).status,'busy')
    assert.equal((await factory().tick()).status,'idle')
    await ordinaryDm('while-drafting')
    assert.equal(ordinary.length,2)
    if(scenario==='owner-arrival')await life.ingestOwnerMessage({messageId:'new-turn',actor:'202',text:'稍后聊'})
    if(scenario!=='timeout')release()
    const result=await pending
    if(scenario==='timeout'){
      release()
      at+=4*60_000
      assert.equal((await factory().tick()).status,'idle')
      assert.equal(life.read().affect.pendingInitiative.requestId,requestId)
    }
    const expected={send:'sent',preview:'preview',skip:'skipped',uncovered:'skipped',timeout:'failed','wrong-request':'failed','owner-arrival':'failed'}
    assert.equal(result.status,expected[scenario],JSON.stringify(result))
    assert.equal(submitted,1)
    assert.equal(dispatches,Number(scenario==='send'))
    const entry=readDeliveries(dir).find(e=>e.requestId===requestId)
    assert.equal(entry.sessionRole,'private-main')
    if(scenario==='send'){
      const sent=life.read().events.filter(e=>e.kind==='sent')
      assert.equal(sent.length,1)
      assert.equal(sent[0].taskId,requestId)
      assert.deepEqual([sent[0].data.planId,sent[0].data.topicId,sent[0].data.requestId],[p.id,p.topicId,requestId])
      assert.equal(entry.retained,false)
      assert.equal(life.read().affect.topics.find(t=>t.id===p.topicId).status,'expressed')
    }
    console.log('PASS initiative session '+scenario)
  }
}finally{fs.rmSync(home,{recursive:true,force:true})}
