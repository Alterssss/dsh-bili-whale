import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const home=fs.mkdtempSync(path.join(os.tmpdir(),'whale-mood-'))
Object.assign(process.env,{HOME:home,USERPROFILE:home,DSH_HOME:home,BILI_WHALE_CONFIG:path.join(home,'config.json')})
try{
  const {createSessionDelivery}=await import('../lib/session-delivery.js')
  const {lifeStore}=await import('../tools/lib/life-runtime.mjs')
  const {makePlan}=await import('../tools/lib/night-plan.mjs')
  const {AFFECT_DEFAULTS}=await import('../tools/lib/affect-config.mjs')
  const {advance,applyEffects,initialAffect,HOUR,DAY}=await import('../tools/lib/affect-engine.mjs')
  const cfg={self:{mid:'101'},owner:{mid:'202'},life:{corpusEnabled:false}}
  fs.writeFileSync(process.env.BILI_WHALE_CONFIG,JSON.stringify(cfg))
  const now=Date.now(),life=lifeStore(cfg,{dshHome:home,now:()=>now,fullConfig:cfg})
  const ledger=path.join(home,'.bili-ai')
  fs.mkdirSync(ledger)
  fs.writeFileSync(path.join(ledger,'quota.json'),JSON.stringify({log:[{share:true,at:new Date(now-5*DAY)}]}))
  await life.claimAffectJob()
  assert.equal(life.read().affect.mood.value,-2)
  await life.claimAffectJob()
  assert.equal(life.read().affect.mood.value,-2)
  const inputs=[]
  const delivery=createSessionDelivery({controller:{create:async()=>({}),prompt:async req=>inputs.push(req)},
    dshHome:home,sessionId:'bili-whale',cwd:home,config:()=>cfg,persona:()=>'PERSONA',
    memoryContext:req=>life.contextSnapshot('',req.memoryScene),now:()=>now})
  const send=async scene=>{
    await delivery.send({content:[{type:'text',text:'试着聊两句'}]},undefined,{memoryScene:scene})
    const text=inputs.at(-1).content[0].text
    assert.equal(text.split('当前角色状态：').length,2)
    for(const word of ['篇幅','口癖与感叹号','表情包','新话题'])assert.ok(text.includes(word))
    return text
  }
  assert.match(await send('private-reply'),/小别扭.*5 天/)
  assert.doesNotMatch(await send('public-comment'),/5 天|小别扭/)
  fs.writeFileSync(path.join(ledger,'dm-await-state.json'),JSON.stringify({owner:'202',lastIncoming:Math.floor(now/1000)}))
  await life.tx(s=>{s.affect.mood.value=8;s.affect.recentChanges.push({at:now,code:'mood:discovery'})})
  assert.match(await send('private-reply'),/上头想分享/)
  assert.equal(new Set(inputs.map(x=>x.sessionId)).size,1)
  const a=initialAffect(now)
  a.mood.value=8
  assert.equal(AFFECT_DEFAULTS.moodHalfLifeHours,16)
  assert.equal(advance(a,now+16*HOUR).mood.value,4)
  const boundary=initialAffect(now)
  const evidence={sourceEventIds:['owner-turn'],quotes:[{eventId:'owner-turn',text:'今天先别发'}],confidence:1}
  applyEffects(boundary,{moodEffects:[{...evidence,category:'frustration'}],topicEffects:[],contextHints:[{...evidence,kind:'owner-busy'}]},
    {id:'boundary',topics:[],sources:[{id:'owner-turn',kind:'received',verifiedRole:'owner'}]},now)
  assert.equal(boundary.mood.value,0)
  console.log('PASS per-delivery tone, public privacy, owner feedback, half-life and once-per-quiet-period offset')

  const night={windows:[{start:'00:00',end:'24:00',wakes:2}],skipChance:0.3}
  const noon=new Date(now).setHours(12,0,0,0)
  const plan=(cfg,feeling)=>makePlan(cfg,{},noon,()=>0.33,feeling)
  assert.equal(plan(night,{}).action,'wake')
  for(const feeling of [{mood:-5},{quiet:true}]){
    const skip=plan(night,feeling)
    assert.equal(skip.action,'skip')
    assert.ok(skip.reason && skip.effectiveSkipChance<=0.42)
    assert.deepEqual(makePlan(night,skip,noon,()=>1),skip)
    assert.equal(plan({...night,skipChance:0},feeling).action,'wake')
  }
  for(const suffix of ['first:skip','second:skip'])await life.recordDelivery({
    requestId:'bili-whale-wake:'+suffix,status:'accepted',attempt:suffix,channel:'wake',sessionId:'browse'})
  assert.equal(life.read().affect.mood.value,6)
  assert.equal(life.read().affect.recentChanges.filter(x=>x.code==='mood:rest').length,1)
  await life.tx(({affect})=>{affect.mood.value=-6})
  assert.equal(makePlan(night,{},noon,()=>0.33).action,'skip')
  console.log('PASS bounded skip uplift, readable reason, preserved zero and repeated skip mood')
}finally{fs.rmSync(home,{recursive:true,force:true})}
