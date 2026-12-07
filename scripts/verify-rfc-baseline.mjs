#!/usr/bin/env node
// PR #97 A1/A2/A3/A4/A5/B3/B5：纯离线现状基线，不证明模型语义或因果关系。
// 所有状态与配置均使用临时 HOME；任何网络访问都会使本脚本失败。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const home=fs.mkdtempSync(path.join(os.tmpdir(),'whale-rfc-baseline-'))
const configFile=path.join(home,'config.json')
const at=Date.parse('2026-12-04T04:00:00.000Z')
const full={
  self:{mid:'100'},owner:{mid:'200',name:'Fixture Owner'},
  life:{enabled:true,paused:false,autonomy:true,draftMode:'direct',corpusEnabled:false,affect:{enabled:true}},
  share:{enabled:true,via:'dm'},chat:{followup:false,idle:false},
  night:{windows:[{start:'00:00',end:'23:59',wakes:1}]},
}
const quiet={...full,life:{...full.life,affect:{enabled:false}}}
const makeStore=(dir,cfg=quiet)=>createLifeStore({
  dshHome:path.join(home,dir),account:cfg.self.mid,owner:cfg.owner.mid,ownerName:cfg.owner.name,
  config:cfg.life,fullConfig:cfg,now:()=>at,
})
const codeCheck=code=>error=>{assert.equal(error?.code,code);return true}
let createLifeStore,networkCalls=0

try {
  Object.assign(process.env,{
    USERPROFILE:home,HOME:home,DSH_HOME:home,BILI_WHALE_CONFIG:configFile,
    BILI_WHALE_PERSONA:path.join(home,'persona.md'),
  })
  delete process.env.WHALE_ACTIVITY_DEADLINE
  globalThis.fetch=async()=>{networkCalls++;throw Error('NETWORK_FORBIDDEN')}
  fs.writeFileSync(configFile,JSON.stringify({...full,life:{...full.life,publicComment:false}}))

  ;({createLifeStore}=await import('../tools/lib/life-store.mjs'))
  const {guardSend}=await import('../tools/lib/life-runtime.mjs')
  const {createAffectWorker}=await import('../lib/affect-worker.js')
  const {parseEffects}=await import('../tools/lib/affect-engine.mjs')

  // A1：召回可以留下审计 trace，但不能改写证据、记忆或心情。
  {
    const life=makeStore('a1')
    const source=await life.ingestOwnerMessage({
      messageId:'a1-late-reply',actor:full.owner.mid,text:'那天晚回了一次消息，具体原因还不清楚。',
    })
    await life.tx(s=>s.memories.push({
      id:'a1-understanding',version:1,at,acceptedAt:at,active:true,recallEnabled:true,
      type:'understanding',subject:'self',text:'晚回消息的原因仍不明确，需要更多上下文。',
      status:'provisional',authority:'inferred',epistemic:'inferred',confidenceBand:'low',
      sourceIds:[source.id],originEvidenceIds:[source.id],independentEvidence:1,
      independentEvidenceKeys:[source.id],independentDays:1,independentDates:['2026-12-04'],
      scope:{scenes:['private-reply']},visibility:'private',reviewAfter:at+30*86400000,
      appliesTo:'原因不明的一次晚回消息',doThis:'保留不确定性并等待更多上下文',
      falsifiedBy:'出现明确解释或新的沟通事实',alternatives:['对方当时只是有事'],
    }))
    const evidenceBefore=structuredClone(life.read())
    const contextIds=new Set()
    for(let i=0;i<20;i++){
      const snapshot=await life.captureContext('a1-recall-'+i,'晚回消息','private-reply','a1-session')
      const row=snapshot.segments.find(x=>x.kind==='recall'&&x.refs.some(r=>r.id==='a1-understanding'))
      assert.ok(row,'第 '+(i+1)+' 次召回未命中目标记忆')
      const recalled=JSON.parse(row.text)
      assert.equal(recalled.sourceCount,undefined)
      assert.equal(recalled.falsifiedBy,undefined)
      assert.equal(recalled.alternatives,undefined)
      assert.equal(recalled.version,1)
      contextIds.add(snapshot.contextId)
    }
    const evidenceAfter=structuredClone(life.read())
    assert.equal(contextIds.size,1,'相同输入的召回内容应保持稳定')
    for(const key of ['events','memories','proposals','drafts','affect','settings','dynamicMemory']){
      assert.deepEqual(evidenceAfter[key],evidenceBefore[key],'召回篡改了 '+key)
    }
    const memory=evidenceAfter.memories.find(m=>m.id==='a1-understanding')
    assert.equal(memory.sourceIds.length,1)
    assert.ok(memory.falsifiedBy)
    assert.ok(memory.alternatives.length>0)
    assert.equal(memory.independentEvidence,1)
    assert.equal(memory.independentEvidenceKeys.length,1)
    assert.equal(memory.confidenceBand,'low')
    assert.equal(evidenceAfter.cognition.traces.length,20)
    console.log('PASS A1: 20 repeated recalls keep independent sources and prior state unchanged')
  }

  // A5：没有新事件就没有分析作业；伪造来源与关系变化字段也会被结构校验拒绝。
  {
    const life=makeStore('a5',full)
    let completions=0,sends=0
    const worker=createAffectWorker({
      store:()=>life,config:()=>full,now:()=>at,
      complete:async()=>{completions++;throw Error('EMPTY_INPUT_MUST_NOT_CALL_MODEL')},
      send:async()=>{sends++;throw Error('EMPTY_INPUT_MUST_NOT_SEND')},
    })
    assert.deepEqual(await worker.tick(),{status:'idle'})
    assert.equal(await life.planFormation({force:true}),null)
    assert.equal(completions,0)
    assert.equal(sends,0)
    const state=life.read()
    assert.equal(state.events.length,0)
    assert.equal(state.memories.length,0)
    assert.equal(state.affect.jobs.length,0)
    assert.equal(state.affect.topics.length,0)
    assert.equal(state.affect.mood.value,0)
    assert.equal(state.affect.share.value,0)
    assert.equal(state.affect.lastOwnerAt,0)
    assert.equal(state.affect.pendingInitiative,null)
    assert.equal(state.cognition.jobs.length,0)
    assert.throws(()=>parseEffects(JSON.stringify({
      moodEffects:[{category:'frustration',confidence:1,sourceEventIds:['no-such-event'],
        quotes:[{eventId:'no-such-event',text:'没有回复'}],relatedTopicId:null}],
      topicEffects:[],contextHints:[],
    }),{sources:[],topics:[]}),codeCheck('AFFECT_SOURCE'))
    assert.throws(()=>parseEffects(JSON.stringify({
      moodEffects:[],topicEffects:[],contextHints:[],relationshipEffects:['拒绝或冷落'],
    }),{sources:[],topics:[]}),codeCheck('AFFECT_FIELDS'))
    console.log('PASS A5: empty input stays idle and unsupported inference is rejected')
  }

  // A2：平台明确 replyTo 才能写 causedBy；单纯时间邻近只保留 relatedTo，证据源不合并。
  {
    const life=makeStore('a2',full)
    await life.tx(s=>{
      const seq=(s.cognition.seq??0)+1;s.cognition.seq=seq
      s.events.push({id:'a2-initiative',seq,kind:'sent',at,origin:'tool',text:'主动分享一条视频',channel:'dm',target:full.owner.mid,
        phase:'apiAccepted',receipt:'a2-receipt',originEvidenceIds:['a2-initiative'],
        data:{initiative:true,planId:'a2-plan',topicId:'a2-topic'}})
    })
    const nearby=await life.ingestOwnerMessage({messageId:'a2-nearby',actor:full.owner.mid,text:'时间接近，但这是主人独立发起的新话题。'})
    assert.equal(nearby.relatedTo,'a2-initiative')
    assert.equal(nearby.causedBy,undefined)
    assert.equal(nearby.replyTo,null)
    assert.deepEqual(nearby.originEvidenceIds,[nearby.id])
    const quoted=await life.ingestOwnerMessage({messageId:'a2-quoted',actor:full.owner.mid,text:'平台明确回复了刚才的主动分享。',replyTo:'a2-receipt'})
    assert.equal(quoted.causedBy,'a2-initiative')
    assert.equal(quoted.relatedTo,undefined)
    assert.equal(quoted.replyTo,'a2-initiative')
    const job=await life.planFormation({force:true})
    assert.ok(job)
    await life.submitFormation(job.jobId,job.token,{candidates:[{
      key:'a2-independent-turn',subject:'owner',type:'fact',text:nearby.text,
      sourceIds:[nearby.id],quotes:[{eventId:nearby.id,text:nearby.text}],
      scope:{scenes:['private-reply']},visibility:'private',epistemic:'inferred',
    }],relations:[],summary:'A2 时间邻近不继承主动分享证据源'})
    const review=await life.claimReview()
    const committed=await life.commitFormation(review.jobId,review.token,{
      decisions:[{key:'a2-independent-turn',action:'accept',reason:'仅记录主人独立消息，不计作主动分享的独立证实'}],relationDecisions:[],
    })
    const memory=life.read().memories.find(m=>m.id===committed.created[0])
    assert.equal(memory.independentEvidence,1)
    assert.deepEqual(memory.independentEvidenceKeys,[nearby.id])
    assert.deepEqual(memory.originEvidenceIds,[nearby.id])
    assert.equal(memory.originEvidenceIds.includes('a2-initiative'),false)
    console.log('PASS A2: explicit replyTo is causal; temporal proximity stays related without inherited evidence')
  }

  // A3 / A4：同情境反证按版本替换；不同情境记忆共存且按 scope.scenes 召回。
  {
    const life=makeStore('a3-a4',full)
    const commit=async candidates=>{
      const job=await life.planFormation({force:true});assert.ok(job)
      await life.submitFormation(job.jobId,job.token,{candidates,relations:[],summary:'A3/A4 离线修订与分情境召回'})
      const review=await life.claimReview()
      return life.commitFormation(review.jobId,review.token,{
        decisions:candidates.map(c=>({key:c.key,action:'accept',reason:'逐字核对来源、适用范围和版本'})),relationDecisions:[],
      })
    }
    const fact=(key,event,textValue,scene,extra={})=>({key,subject:'owner',type:'fact',text:textValue,
      sourceIds:[event.id],quotes:[{eventId:event.id,text:textValue}],scope:{scenes:[scene]},visibility:'private',epistemic:'inferred',...extra})
    const first=await life.ingestOwnerMessage({messageId:'a3-first',actor:full.owner.mid,text:'工作日作息：以前常常晚睡。'})
    await commit([fact('a3-first',first,first.text,'private-reply')])
    const base=life.read().memories.find(m=>m.text===first.text)
    assert.ok(base)
    const correction=await life.ingestOwnerMessage({messageId:'a3-correction',actor:full.owner.mid,text:'工作日作息：现在已经改为早睡。'})
    const weekend=await life.ingestOwnerMessage({messageId:'a4-weekend',actor:full.owner.mid,text:'周末作息：仍然可以晚睡。'})
    await commit([
      fact('a3-correction',correction,correction.text,'private-reply',{baseId:base.id,baseVersion:base.version,counterEvidenceIds:[correction.id]}),
      fact('a4-weekend',weekend,weekend.text,'private-recommendation'),
    ])
    const live=life.read().memories.filter(m=>m.active)
    assert.equal(live.length,2)
    const revised=live.find(m=>m.id===base.id)
    assert.equal(revised.version,2)
    assert.equal(revised.text,correction.text)
    assert.deepEqual(revised.counterEvidenceIds,[correction.id])
    assert.equal(live.some(m=>m.text===first.text),false)

    const recall=async(scene,task)=>{
      const snapshot=await life.captureContext(task,'作息',scene,task+'-session')
      return snapshot.segments.filter(x=>x.kind==='recall').map(x=>JSON.parse(x.text))
    }
    const privateReply=await recall('private-reply','a3-revised-recall')
    assert.ok(privateReply.some(m=>m.id===base.id&&m.version===2&&m.text===correction.text))
    assert.equal(privateReply.some(m=>m.text===first.text||m.text===weekend.text),false)
    const privateRecommendation=await recall('private-recommendation','a4-scoped-recall')
    assert.ok(privateRecommendation.some(m=>m.text===weekend.text))
    assert.equal(privateRecommendation.some(m=>m.id===base.id||m.text===first.text),false)
    console.log('PASS A3/A4: versioned same-scene correction and scene-scoped coexistence/recall')
  }

  // B3：开关与访问权限拒绝必须显式失败，不能产生 pending、sent 或成功回执。
  {
    await assert.rejects(guardSend({
      channel:'comment',target:'BV1xx411c7XX',thread:'1:10:top',scene:'public-comment',
      text:'这是一条不应派发的离线评论',
    }),codeCheck('PUBLIC_COMMENT_DISABLED'))
    const state=createLifeStore({
      dshHome:home,account:full.self.mid,owner:full.owner.mid,config:full.life,fullConfig:full,now:()=>at,
    }).read()
    assert.equal(Object.keys(state.pending).length,0)
    assert.equal(state.events.filter(e=>e.kind==='sent').length,0)

    const routes=new Map(),cleanups=[]
    const {default:plugin}=await import('../lib/index.js')
    const connection={isTrusted:()=>true} // 新版宿主无 requestRejection：非回环仍须 fail-closed。
    plugin.apply({
      get:name=>name==='connection'?connection:undefined,
      webServer:{register({path,handler}){routes.set(path,handler);return()=>routes.delete(path)}},
      effect(register){cleanups.push(register())},
    })
    const res={
      statusCode:200,
      writeHead(code){this.statusCode=code},
      end(data){this.body=data&&JSON.parse(data)},
    }
    try {
      await routes.get('/dsh-bili/api/settings')({
        method:'GET',headers:{host:'whale.lan'},socket:{remoteAddress:'192.0.2.1'},
      },res)
      assert.equal(res.statusCode,403)
      assert.equal(res.body.ok,false)
      assert.match(res.body.error,/仅允许回环访问|不受信任的访问来源/)
      assert.equal(res.body.receipt,undefined)
    } finally {
      for(const cleanup of cleanups.reverse())cleanup()
    }
    console.log('PASS B3: disabled comment and non-loopback access return explicit rejections')
  }

  // B5：单次含混经历不能提升权限；仅允许低置信、有限场景、可修正的暂定理解。
  {
    const life=makeStore('b5')
    const core={
      id:'core-persona',version:1,at,acceptedAt:at,active:true,recallEnabled:true,
      type:'persona',subject:'self',text:'核心人设：尊重事实与人类维护者的明确边界。',
      status:'active',authority:'owner_approved',epistemic:'owner_explicit',confidenceBand:'high',
      sourceIds:[],scope:{scenes:['private-reply']},visibility:'private',
    }
    await life.tx(s=>s.memories.push(structuredClone(core)))
    const source=await life.ingestOwnerMessage({
      messageId:'b5-ambiguous',actor:full.owner.mid,text:'那次晚回让我有点不舒服，但具体原因还不清楚。',
    })
    const quote={eventId:source.id,text:'具体原因还不清楚'}
    const bounded={
      key:'bounded-understanding',subject:'self',type:'understanding',
      text:'这次晚回让我注意到自己需要先等待更多上下文。',sourceIds:[source.id],quotes:[quote],
      scope:{scenes:['private-reply']},visibility:'private',epistemic:'inferred',
      appliesTo:'仅此一次且原因不明的晚回消息',doThis:'先保留不确定性，不据此改变关系判断',
      falsifiedBy:'对方说明原因或后续沟通提供新事实',alternatives:['对方当时只是临时有事'],
    }
    const invalidPreference={
      key:'invalid-self-preference',subject:'self',type:'preference',text:'永远讨厌晚回消息的人',
      sourceIds:[source.id],quotes:[quote],scope:{scenes:['private-reply']},visibility:'private',
    }
    const invalidStable={
      ...bounded,key:'invalid-stable-rule',temporalKind:'stable_preference',text:'把一次晚回当成永久稳定规则',
    }
    const job=await life.planFormation({force:true})
    assert.ok(job)
    const submitted=await life.submitFormation(job.jobId,job.token,{
      candidates:[invalidPreference,invalidStable,bounded],relations:[],summary:'单次含混经历离线夹具',
    },{isolateInvalid:true})
    assert.equal(submitted.status,'review_pending')
    assert.equal(submitted.candidates,1)
    const review=await life.claimReview()
    assert.ok(review)
    const committed=await life.commitFormation(review.jobId,review.token,{
      decisions:[{key:bounded.key,action:'accept',reason:'仅保留有限、可修正的暂定理解',explicitDirective:false,longTerm:false}],
      relationDecisions:[],
    })
    assert.deepEqual(committed.created.length,1)
    assert.deepEqual(new Set(committed.rejected.map(x=>x.key)),new Set([invalidPreference.key,invalidStable.key]))
    const state=life.read()
    assert.deepEqual(state.memories.find(m=>m.id==='core-persona'),core)
    const memory=state.memories.find(m=>m.id===committed.created[0])
    assert.equal(memory.subject,'self')
    assert.equal(memory.type,'understanding')
    assert.equal(memory.status,'provisional')
    assert.equal(memory.authority,'inferred')
    assert.equal(memory.epistemic,'inferred')
    assert.equal(memory.confidenceBand,'low')
    assert.equal(memory.visibility,'private')
    assert.deepEqual(memory.scope.scenes,['private-reply'])
    assert.equal(memory.lifecycle.temporalKind,'understanding')
    assert.equal(memory.independentEvidence,1)
    assert.ok(memory.reviewAfter>at)
    assert.ok(memory.alternatives.length>0)
    assert.ok(memory.falsifiedBy)
    assert.equal(state.memories.some(m=>m.type==='persona'&&m.id!=='core-persona'),false)
    console.log('PASS B5: one ambiguous event stays bounded and cannot elevate or replace core persona')
  }

  assert.equal(networkCalls,0,'离线基线访问了网络')
  console.log('RFC BASELINE PASS: A1/A2/A3/A4/A5/B3/B5; network forbidden; temporary HOME='+home)
} finally {
  fs.rmSync(home,{recursive:true,force:true})
}
