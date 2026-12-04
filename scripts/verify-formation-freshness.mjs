import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const dir=fs.mkdtempSync(path.join(os.tmpdir(),'whale-freshness-'))
Object.assign(process.env,{HOME:dir,USERPROFILE:dir,DSH_HOME:dir,BILI_WHALE_CONFIG:path.join(dir,'config.json')})
const {lifeStore}=await import('../tools/lib/life-runtime.mjs')
const {formationPrompt}=await import('../lib/formation-worker.js')
const {activeCommitments}=await import('../lib/scheduler.js')
const MIN=60000,DAY=1440*MIN
let at=Date.parse('2026-12-04T15:59:00Z')
const full={self:{mid:'1'},owner:{mid:'2'},life:{learningDailyJobs:4,affect:{enabled:false}}}
const fixture=(name,cfg=full)=>lifeStore(cfg,{dshHome:path.join(dir,name),now:()=>at,fullConfig:cfg})
async function commit(store,job,candidates=[],decisions=[]){
  await store.submitFormation(job.jobId,job.token,{candidates,relations:[],summary:'离线归纳'})
  const review=await store.claimReview()
  return store.commitFormation(review.jobId,review.token,{decisions,relationDecisions:[]})
}
function insert(store,events){return store.tx(s=>{
  for(const e of events)s.events.push({id:e.id,seq:++s.cognition.seq,origin:'tool',text:e.id,...e})
})}
const owner=(id,text,time=at)=>({id,kind:'received',origin:'owner',verifiedRole:'owner',channel:'bili-dm',at:time,text})
const sent=(id,time,fields={})=>({id,kind:'sent',channel:'dm',target:'2',at:time,phase:'apiAccepted',receipt:'receipt-'+id,...fields})
try{
  const life=fixture('pools')
  await insert(life,[{id:'old',kind:'observed',at:at-2*DAY},owner('turn','看看画展',at-16*MIN),
    sent('before',at-26*MIN),sent('after',at-6*MIN),sent('outside',at-27*MIN),
    {...owner('task','接上次的约定',at-40*MIN),taskId:'t'},sent('same-task',at-2*DAY,{taskId:'t'}),
    sent('dynamic',at-30*MIN,{channel:'dynamic'})])
  const fresh=await life.planFormation({preferFresh:true})
  assert.deepEqual(fresh.input.events.filter(e=>e.backgroundOf).map(e=>[e.id,e.backgroundOf]),
    [['before','turn'],['after','turn'],['same-task','task']])
  assert.ok(fresh.input.events.every((e,i,list)=>i===0||list[i-1].seq<e.seq))
  await commit(life,fresh)
  let f=life.learningStatus().freshness
  assert.equal(f.todayCommitted,1)
  assert.equal(f.latestOwnerConsumed,true)
  assert.equal(f.orphanSentConsumed,2)
  assert.equal(f.unconsumedPrimary,1)
  assert.equal(f.unconsumedSent,0)
  at+=MIN
  f=life.learningStatus().freshness
  assert.equal(f.todayCommitted,0)
  assert.equal(f.todayAttempts,0)
  const debt=await life.planFormation()
  assert.ok(debt && debt.input.events.some(e=>e.id==='old'))
  await commit(life,debt)
  assert.equal(life.learningStatus().freshness.unconsumedPrimary,0)
  console.log('PASS single cursor, Beijing midnight, paired turns, orphan closure, debt after 60s')
  const legacy=fixture('legacy-accounting')
  await legacy.tx(s=>s.cognition.jobs.push({id:'utc-legacy',at,committedAt:at,stage:'committed',day:'2026-12-04',inputs:[]}))
  assert.equal(legacy.learningStatus().freshness.todayCommitted,1)
  const {archiveLifeState}=await import('../tools/lib/life-archive.mjs')
  const saved=legacy.read()
  saved.events=[{id:'processed',seq:2,kind:'observed',at:at-35*DAY},{id:'untouched',seq:3,kind:'observed',at:at-35*DAY}]
  saved.cognition.cursor=1;saved.cognition.consumed=[2];saved.affect.cursor=3
  archiveLifeState(saved,{dir:legacy.dir,now:()=>at,cfg:{retentionDays:30,duplicateHours:24,maxEvents:100,forgetExpiredEvents:false}},true)
  assert.equal(saved.cognition.archivedUnprocessed,1)
  console.log('PASS legacy UTC job dates and jump-read archive accounting')

  const paced=fixture('paced')
  at=Date.parse('2026-12-05T00:00:00Z') // 08:00 Beijing
  await insert(paced,Array.from({length:55},(_,i)=>({id:'old'+i,kind:'observed',at:at-2*DAY})))
  for(let i=0;i<2;i++){await commit(paced,await paced.planFormation());at+=MIN}
  assert.equal(await paced.planFormation(),null)
  at+=12*60*MIN
  await paced.ingestOwnerMessage({actor:'2',messageId:'this-week',text:'这周少看剧透'})
  const early=await paced.planFormation()
  if(early){assert.ok(!early.input.events.some(e=>e.text==='这周少看剧透'));await commit(paced,early)}
  at+=6*MIN
  const recent=await paced.planFormation({preferFresh:true})
  const src=recent.input.events.find(e=>e.text==='这周少看剧透')
  assert.ok(src)
  const pref={key:'p',subject:'owner',type:'preference',text:src.text,scope:{scene:'watch',scenes:['private-reply'],field:'keyword',value:'剧透'},effect:'exclude',
    epistemic:'owner_explicit',visibility:'private',quotes:[{eventId:src.id,text:src.text}],sourceIds:[src.id]}
  const commitment={...pref,key:'c',type:'commitment',scope:{scenes:['private-reply']}}
  const decision=key=>({key,action:'accept',reason:'主人明确提出本周安排',explicitDirective:true,longTerm:false})
  await commit(paced,recent,[pref,commitment],[decision('p'),decision('c')])
  const expiry=Date.parse('2026-12-06T16:00:00Z')
  assert.equal(paced.read().memories.find(m=>m.type==='preference').expiresAt,expiry)
  assert.equal(paced.preferences({title:'剧透'}).excluded,true)
  assert.equal(activeCommitments(paced,at).length,1)
  at=expiry
  assert.equal(paced.preferences({title:'剧透'}).excluded,false)
  assert.equal(activeCommitments(paced,at).length,0)
  console.log('PASS evening reserve, owner silence, short-term preference and commitment expiry')

  const a2=fixture('a2')
  await insert(a2,[sent('initiative',at,{data:{initiative:true,planId:'p',topicId:'t'}})])
  const incoming=(id,replyTo)=>a2.ingestOwnerMessage({actor:'2',messageId:id,text:'接着聊',replyTo})
  const nearby=await incoming('near')
  assert.equal(nearby.relatedTo,'initiative');assert.equal(nearby.causedBy,undefined);assert.equal(nearby.replyTo,null)
  const quoted=await incoming('quoted','receipt-initiative')
  assert.equal(quoted.causedBy,'initiative');assert.equal(quoted.relatedTo,undefined)
  assert.equal((await incoming('missing','not-a-receipt')).causedBy,undefined)
  await insert(a2,[sent('second',at,{data:{initiative:true,planId:'p2',topicId:'t2'}})])
  assert.equal((await incoming('ambiguous')).relatedTo,undefined)

  const review=formationPrompt({stage:'review'})
  assert.match(review,/同情境反证.*baseId\/baseVersion.*disputed/)
  assert.match(review,/不同情境.*scope.scenes.*工作日.*周末/)
  // Run the existing versioned review/commit path with modeled extract/review outputs.
  const scoped=fixture('scope-revision')
  const fact=(id,statement,scene)=>({key:id,subject:'owner',type:'fact',text:statement,
    sourceIds:[id],quotes:[{eventId:id,text:statement}],scope:{scenes:[scene]},visibility:'private',epistemic:'inferred'})
  const yes=key=>({key,action:'accept',reason:'逐字核对主人表态'})
  const first='工作日我喜欢晚睡',changed='工作日我现在早睡',other='周末我仍然晚睡'
  await insert(scoped,[owner('weekday',first,at-8*MIN)])
  await commit(scoped,await scoped.planFormation({force:true}),[fact('weekday',first,'private-reply')],[yes('weekday')])
  const base=scoped.read().memories[0]
  await insert(scoped,[owner('correction',changed,at),owner('weekend',other,at)])
  await commit(scoped,await scoped.planFormation({force:true}),[
    {...fact('correction',changed,'private-reply'),baseId:base.id,baseVersion:base.version,counterEvidenceIds:['correction']},
    fact('weekend',other,'private-recommendation')],[yes('correction'),yes('weekend')])
  const live=scoped.read().memories.filter(m=>m.active)
  assert.equal(live.length,2)
  assert.equal(live.find(m=>m.id===base.id).version,2)
  assert.deepEqual(live.find(m=>m.id===base.id).counterEvidenceIds,['correction'])
  assert.deepEqual(live.map(m=>[m.text,m.scope.scenes[0]]),[[changed,'private-reply'],[other,'private-recommendation']])
  console.log('PASS A2 reference distinction, A3 versioned correction, A4 scoped coexistence')

  const failed=fixture('failures')
  await insert(failed,[owner('bad','坏批次',at-12*MIN)])
  let j=await failed.planFormation()
  for(let n=0;n<3;n++){
    await failed.failFormationAttempt(j.jobId,j.token,'extract',{code:'FORMATION_FAILED'})
    if(n<2){at+=(2**n)*MIN;j=await failed.claimFormationRetry();assert.ok(j)}
  }
  f=failed.learningStatus().freshness
  assert.equal(f.todayCommitted,0);assert.equal(f.todayAttempts,3);assert.ok(f.nextRetryAt>at)
  assert.equal(await failed.planFormation({force:true}),null)
  await insert(failed,[owner('new','不受旧事件失败影响',at-8*MIN)])
  assert.ok(await failed.planFormation({preferFresh:true}))
  const capped=fixture('attempt-cap')
  await insert(capped,[owner('budget','检查尝试上限',at-8*MIN)])
  await capped.tx(s=>{s.cognition.formationAttempts=Array(24).fill(at)})
  assert.equal(await capped.planFormation({preferFresh:true}),null)
  console.log('PASS separate commit/attempt accounts, event backoff and rolling hourly cap')
}finally{fs.rmSync(dir,{recursive:true,force:true})}
