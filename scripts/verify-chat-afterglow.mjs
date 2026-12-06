import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {createChatAfterglow,buildAfterglowPrompt} from '../lib/chat-afterglow.js'
import {createAffectWorker} from '../lib/affect-worker.js'
import {chatOpportunity,opportunityChatConfig} from '../tools/lib/chat-opportunity.mjs'
import {hash} from '../tools/lib/affect-engine.mjs'

const root=fs.mkdtempSync(path.join(os.tmpdir(),'whale-afterglow-'))
Object.assign(process.env,{HOME:root,USERPROFILE:root,DSH_HOME:root,BILI_WHALE_CONFIG:path.join(root,'config.json')})
const {lifeStore}=await import('../tools/lib/life-runtime.mjs')
const MIN=60000,start=Date.parse('2026-12-06T02:00:00Z')
const cfg={self:{mid:'1'},owner:{mid:'2'},chat:{followup:true,idle:true,chance:1},life:{draftMode:'direct'}}
function fixture(name,roll=0){
  const dir=path.join(root,name)
  fs.mkdirSync(dir)
  const s={events:[],pending:{},affect:{chatAttempts:[]}},clock={at:start},config=structuredClone(cfg)
  const life={dir,read:()=>s}
  let draws=0
  const controller=()=>createChatAfterglow({life,config:()=>config,now:()=>clock.at,random:()=>{draws++;return roll}})
  const incoming=(extra={})=>s.events.push({seq:s.events.length+1,kind:'received',channel:'bili-dm',actor:'2',verifiedRole:'owner',at:clock.at,text:'昨天那期怎么样',...extra})
  const sent=(extra={})=>s.events.push({seq:s.events.length+1,kind:'sent',channel:'dm',target:'2',at:clock.at,text:'那段水面很好看',receipt:'receipt',phase:'apiAccepted',...extra})
  const turn=()=>{incoming();sent()}
  return {s,clock,life,controller,incoming,sent,turn,config,draws:()=>draws}
}
const rename=fs.renameSync,write=fs.writeFileSync
let heavyWrites=0
const count=file=>{if(typeof file==='string'&&['state.json','checkpoint.json'].includes(path.basename(file)))heavyWrites++}
fs.renameSync=(from,to)=>{count(to);return rename(from,to)}
fs.writeFileSync=(file,...args)=>{count(file);return write(file,...args)}
try{
  for(const [name,roll,minutes] of [['text',0,10],['image',0.999,18]]){
    const f=fixture(name,roll),c=f.controller()
    f.incoming();f.clock.at+=MIN
    f.sent(name==='image'?{text:'',data:{contentKind:'image'}}:{})
    f.clock.at+=1000
    f.sent({data:{share:true}});f.sent({data:{initiative:true}});f.sent({target:'3'});f.sent({receipt:''})
    const replyAt=start+MIN
    const waiting=await c.tick()
    assert.equal(waiting.dueAt,replyAt+minutes*MIN);assert.equal(waiting.expireAt,replyAt+25*MIN)
    f.clock.at=waiting.dueAt-1
    assert.equal((await f.controller().tick()).status,'waiting')
    f.clock.at++
    const results=await Promise.all([c.tick(),f.controller().tick()])
    assert.deepEqual(results.map(x=>x.status).sort(),['claimed','consumed'])
    const claim=results.find(x=>x.status==='claimed')
    assert.equal(claim.sessionRole,'private-main');assert.equal(claim.elapsedMinutes,minutes);assert.equal(f.draws(),1)
    assert.equal((await c.checkClaim(claim.requestId)).status,'ready')
    assert.equal((await c.markFailed(claim.requestId)).status,'unconfirmed')
    assert.equal((await f.controller().tick()).status,'consumed')
    assert.equal((await c.checkClaim(claim.requestId)).reason,'unconfirmed')
    assert.equal((await f.controller().markDelivered(claim.requestId)).status,'delivered')
    assert.equal((await c.markDelivered(claim.requestId)).status,'stale')
    assert.equal((await c.tick()).status,'delivered')
  }

  const f=fixture('cancel'),c=f.controller()
  f.sent();f.clock.at++;f.incoming()
  assert.equal((await c.tick()).status,'idle') // reply predates owner
  f.sent({at:start});assert.equal((await c.tick()).status,'idle')
  f.sent();await c.tick()
  f.clock.at+=MIN
  for(const input of [{text:' '},{channel:'other'},{verifiedRole:'other'}])f.incoming(input)
  assert.equal((await c.tick()).status,'waiting')
  f.incoming();f.clock.at+=10*MIN
  assert.equal((await c.tick()).status,'idle')
  f.sent();const next=await c.tick()
  f.clock.at=next.dueAt
  for(const [env,reason] of [[{busy:true},'busy'],[{networkPaused:true},'network'],[{unconfirmed:true},'unconfirmed']]){
    assert.equal((await c.tick(env)).reason,reason)
  }
  f.s.pending.dm={channel:'dm',target:'2'}
  assert.equal((await c.tick()).reason,'unconfirmed')
  delete f.s.pending.dm
  f.clock.at=next.expireAt
  assert.equal((await c.tick({busy:true})).status,'expired')
  assert.equal((await c.tick()).status,'expired')
  const off=fixture('off')
  off.turn();delete off.config.chat.followup
  assert.equal((await off.controller().tick()).status,'disabled')
  assert.ok(!fs.existsSync(path.join(off.life.dir,'afterglow.json')))
  const zero=fixture('zero'),z=zero.controller()
  zero.config.chat.dailyMax=0;zero.turn();await z.tick();zero.clock.at+=10*MIN
  assert.equal((await z.tick()).reason,'daily-max')
  zero.config.chat.dailyMax=3
  const inFlight=await z.tick()
  zero.clock.at++;zero.incoming()
  assert.notEqual((await z.checkClaim(inFlight.requestId)).status,'ready')
  await z.markFailed(inFlight.requestId,{unconfirmed:false})
  zero.sent()
  zero.s.affect.chatAttempts=['followup:'+zero.clock.at]
  assert.equal((await z.tick()).status,'consumed')
  const limits=fixture('limits'),g=limits.controller()
  let last
  for(let i=0;i<4;i++){
    limits.clock.at=i===0?start:last+34*MIN
    limits.turn()
    const a=await g.tick();limits.clock.at=a.dueAt
    if(i===3){assert.equal((await g.tick()).reason,'daily-max');break}
    if(i){assert.equal((await g.tick()).reason,'cooldown');limits.clock.at=last+45*MIN}
    const claim=await g.tick();assert.equal(claim.status,'claimed')
    await g.markDelivered(claim.requestId);last=limits.clock.at
  }
  limits.clock.at=start+1440*MIN;limits.turn();const tomorrow=await g.tick()
  limits.clock.at=tomorrow.dueAt
  const fresh=await g.tick();assert.equal(fresh.status,'claimed')
  assert.equal((await g.markFailed(fresh.requestId,{unconfirmed:false})).status,'failed')
  assert.equal((await g.tick()).status,'failed')

  for(const [time,status] of [['2026-12-06T15:00:00Z','quiet'],['2026-12-06T00:59:00Z','quiet'],['2026-12-06T01:00:00Z','claimed']]){
    const q=fixture('quiet-'+Date.parse(time));q.clock.at=Date.parse(time)-10*MIN;q.turn()
    const control=q.controller();await control.tick();q.clock.at+=10*MIN
    const r=await control.tick();assert.equal(r.reason??r.status,status)
  }
  assert.equal(heavyWrites,0)
  const prompt=buildAfterglowPrompt({elapsedMinutes:12,stickerHint:'表情包提示'})
  for(const word of ['12 分钟','安静结束','表情包提示','在吗','带一帧'])assert.ok(prompt.includes(word))
  console.log('PASS timing, guards, cancellation, text/image receipts, restart single-flight, settlement and zero life writes')

  const a=fixture('affect'),state=a.s
  a.turn();state.affect.lastOwnerAt=start;a.clock.at+=MIN
  let claims=0,generations=0,sends=0
  const store={...a.life,claimAffectJob:()=>null,claimAffectCoverage:()=>null,tx:fn=>fn(state),
    claimAffectInitiative(full){
      claims++
      const opportunity=chatOpportunity(state,full,a.clock.at)
      assert.equal(opportunity.kind,'idle')
      const p={id:'plan',status:'generating',opportunity,chatSignature:hash(opportunityChatConfig(full.chat)),
        topic:{summary:'水面',sources:[]},context:''}
      state.affect.pendingInitiative=p
      return structuredClone(p)
    },
    finishAffectPlan(){assert.equal(state.affect.pendingInitiative.chatSignature,hash(opportunityChatConfig(a.config.chat)))},
  }
  const worker=createAffectWorker({store:()=>store,config:()=>a.config,now:()=>a.clock.at,skipFollowup:true,
    complete:async({prompt})=>{generations++;assert.match(prompt,/久未联系/);return '{"action":"skip"}'},send:()=>{sends++}})
  assert.equal(chatOpportunity(state,a.config,a.clock.at).kind,'followup')
  assert.equal((await worker.tick()).status,'idle');assert.equal(claims,0)
  a.clock.at+=4*60*MIN
  assert.equal((await worker.tick()).status,'skipped')
  assert.deepEqual([claims,generations,sends],[1,1,0])
  console.log('PASS followup bypasses background claim while idle retains its real configuration signature')

  const full={...structuredClone(cfg),life:{autonomy:true,draftMode:'direct',corpusEnabled:false}}
  const live=lifeStore(full,{dshHome:path.join(root,'real-idle'),now:()=>start,fullConfig:()=>full})
  const text='光照进玻璃时会变色'
  await live.tx(({affect})=>{
    affect.lastOwnerAt=start-4*60*MIN
    affect.topics.push({id:'topic',revision:1,status:'open',visibility:'private',createdAt:start,
      summary:text,reasonToShare:text,priority:1,credit:1,accrualAdded:0,nextAccrualAt:start+MIN,expiresAt:start+60*MIN,
      sources:[{id:'source',kind:'video-read',publicMaterial:true}],sourceEventIds:['source']})
  })
  const actual=createAffectWorker({config:()=>full,store:()=>live,now:()=>start,
    complete:async({stage})=>stage==='generate'?JSON.stringify({action:'send',text}):JSON.stringify({covered:true,quote:text}),
    send:async({planId,draftId})=>{
      assert.equal(live.read().affect.pendingInitiative.opportunity.kind,'idle')
      const req=live.validateAffectPlanRequest(planId,draftId,text,full)
      const token=await live.reserve({...req,share:true})
      await live.dispatch(token,async()=>({}))
      await live.settle(token,{status:'sent',receipt:'real-store-fixture'})
      return {ok:true}
    }})
  const sentResult=await actual.tick({skipFollowup:true})
  assert.equal(sentResult.status,'sent',JSON.stringify(sentResult))
  console.log('PASS real idle claim, draft, authorization, dispatch and receipt settlement')
}finally{
  fs.renameSync=rename;fs.writeFileSync=write
  fs.rmSync(root,{recursive:true,force:true})
}


// 3E wiring: afterglow channel isolation + private-main/stickerHint delivery args.
{
  const delivery=fs.readFileSync(new URL('../lib/session-delivery.js', import.meta.url), 'utf8')
  const scheduler=fs.readFileSync(new URL('../lib/scheduler.js', import.meta.url), 'utf8')
  assert.ok(delivery.includes("bili-whale-afterglow:") && delivery.includes("'afterglow'"), 'session-delivery 未识别 afterglow 频道')
  assert.ok(scheduler.includes("bili-whale-afterglow:"), 'scheduler 缺少 afterglow requestId')
  assert.ok(scheduler.includes("await afterglowTick()"), 'tick 未挂 afterglowTick')
  assert.ok(scheduler.includes("skipFollowup:true"), 'affect-worker 未跳过旧 followup')
  assert.ok(scheduler.includes("memoryScene:'private-reply'") && scheduler.includes("sessionRole:'private-main'"), 'afterglow 投递未使用 private-main/private-reply')
  assert.ok(scheduler.includes("stickerHint()"), 'afterglow prompt 未注入 stickerHint')
  console.log('PASS afterglow channel isolation, private-main/private-reply delivery and stickerHint wiring')
}
