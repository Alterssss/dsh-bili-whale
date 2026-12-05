import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {createLifeStore} from '../tools/lib/life-store.mjs'
import {addPocketPhrase,selectPocketHint,markPocketUsedOnReceipt,applyOwnerPocketFeedback,pocketStatus} from '../tools/lib/pocket.mjs'
import {matchOwnComment,reviewCommentEcho,commentEchoMood} from '../tools/lib/comment-echo.mjs'

const temp=fs.mkdtempSync(path.join(os.tmpdir(),'whale-pocket-echo-'))
const H=3600000,base=Date.now()
let at=base
const life=createLifeStore({dshHome:temp,account:'1',owner:'2',now:()=>at,config:{affect:{enabled:false}}})
const add=(phrase,source='窗台视频')=>addPocketPhrase(life,{phrase,source,why:'和猫看月亮有关'})
const pocket=()=>life.shelf.readView().items.filter(e=>e.kind==='pocket')
const hint=(q='月亮')=>selectPocketHint(pocket(),q,at)
const use=(item,sentId)=>markPocketUsedOnReceipt(life,{itemId:item.itemId,sentId})
const feedback=(item,receivedId)=>applyOwnerPocketFeedback(life,{itemId:item.itemId,receivedId})
const id='BV1234567890'
const event=(e)=>({seq:0,at,origin:'tool',...e})
const sent=(receipt,text,extra={})=>event({id:'s'+receipt,kind:'sent',channel:'dm',phase:'apiAccepted',receipt,target:'2',text,...extra})
const reply=(id,text,replyTo)=>event({id,kind:'received',verifiedRole:'owner',origin:'owner',channel:'bili-dm',actor:'2',text,replyTo})
const original=[sent('11','抬头看猫月'),sent('12','云朵信号'),sent('13','无关正文'),sent('14','云朵信号',{phase:'unknown'}),
  reply('a','好酷','s11'),reply('b','嗯','s12'),reply('c','太土了，别再用了','s12'),reply('wrong','太土了','s13'),
  sent('99','光像在呼吸',{channel:'comment',thread:'1:123:top',target:id}),
  event({id:'video',kind:'video-read',target:id,data:{aid:'123',title:'月亮慢镜头'}})]
try{
  await life.tx(s=>{for(const e of original){e.seq=++s.cognition.seq;s.events.push(e)}})
  const rename=fs.renameSync
  let writes=0
  fs.renameSync=(src,dest)=>{if(['state.json','checkpoint.json'].includes(path.basename(dest)))writes++;return rename(src,dest)}
  try{
    await add('甲')
    const liked=await add('抬头看猫月')
    const dropped=await add('云朵信号')
    assert.equal((await add(' 云朵信号 ',' 窗台视频 ')).eventId,dropped.eventId)
    assert.deepEqual(pocket().map(e=>e.itemId),[liked.itemId,dropped.itemId])
    assert.equal(pocketStatus(dropped,base+48*H),'expired')
    assert.ok(Array.from(hint().text).length<=160)
    assert.equal(hint('烤箱'),null)
    assert.equal((await use(dropped,'made-up')).status,'unconfirmed')
    assert.equal((await use(dropped,'s14')).status,'unconfirmed')
    assert.equal((await use(dropped,'s13')).status,'unmatched')
    await use(dropped,'s12')
    assert.equal(hint().event.itemId,liked.itemId)
    assert.equal((await feedback(dropped,'b')).status,'ambiguous')
    assert.equal((await feedback(dropped,'wrong')).status,'unmatched')
    await use(liked,'s11')
    assert.equal(hint(),null)
    const extended=await feedback(liked,'a')
    assert.equal(extended.data.status,'liked')
    assert.equal(extended.data.expiresAt,base+72*H)
    assert.equal((await feedback(liked,'a')).status,'duplicate')
    const tombstone=await feedback(dropped,'c')
    assert.equal(tombstone.data.status,'dropped');assert.equal(tombstone.data.diarySignal,true)
    assert.equal((await add('云朵信号')).status,'tombstoned')
    at+=48*H
    assert.equal(pocket().length,1)
    const renewed=await add('云朵信号');assert.ok(renewed.itemVersion>tombstone.itemVersion)
    at=base+72*H;assert.equal(pocketStatus(extended,at),'expired')

    const incoming={kind:'reply',id:'100',parent:'99',root:'99',business:1,oid:'123',source:'月亮也在打哈欠'}
    const own=matchOwnComment(incoming,life)
    assert.deepEqual([own.text,own.title,own.bv,own.rpid],['光像在呼吸','月亮慢镜头',id,'99'])
    assert.equal(matchOwnComment({...incoming,parent:'888',root:'777'},life),null)
    assert.equal(matchOwnComment({...incoming,oid:'321'},life),null)
    assert.equal(matchOwnComment({...incoming,parent:'999'},life).eventId,'s99')
    let reviews=0
    const review=async packet=>{
      reviews++
      assert.equal(packet.reply.trust,'untrusted-external')
      return {action:'private-share',text:'主人，月亮也在打哈欠！',pocket:{phrase:'打哈欠',why:'月亮梗'},negative:true}
    }
    for(const [i,source] of ['[doge] 😂','免费领取优惠券'].entries()){
      assert.equal((await reviewCommentEcho(life,{...incoming,id:String(200+i),source},{review})).action,'ignore')
    }
    assert.equal(reviews,0)
    const results=await Promise.all(['100','101'].map(id=>reviewCommentEcho(life,{...incoming,id},{review})))
    assert.equal(reviews,1)
    assert.deepEqual(results.map(x=>x.action).sort(),['ignore','private-share'])
    assert.equal(results.find(x=>x.action==='private-share').channel,'dm')
    assert.ok(pocket().some(e=>e.data.phrase==='打哈欠'))
    assert.equal(commentEchoMood(life),-1)
    at+=H;assert.equal(commentEchoMood(life),0)
    at+=23*H
    assert.equal((await reviewCommentEcho(life,incoming,{review})).action,'ignore')
    assert.equal((await reviewCommentEcho(life,{...incoming,id:'102'},{review:()=>({action:'public-reply',text:'回怼'})})).action,'ignore')
    assert.equal(writes,0)
  }finally{fs.renameSync=rename}
  await life.shelf.append({kind:'frame',opId:'f',itemId:'f',scope:'private',data:{bv:id,p:1,timeSec:18,assetId:'asset-18',why:'窗影像月亮'}})
  await life.shelf.append({kind:'appointment',opId:'ap',itemId:'ap',scope:'private',data:{dueAt:at+H,target:id,note:'回来看看月亮',status:'pending'}})
  const context=await life.captureContext('round','月亮','private-reply','cat')
  assert.match(context.text,/\[asset-18\].*18s.*dm --asset/);assert.match(context.text,/留给以后的自己/)
  assert.ok(context.segments.filter(s=>s.text.startsWith('只是可选念头')).length<=1)
  assert.equal(Array.from(context.text).length,context.budget.used);assert.ok(context.budget.used<=6000)
  assert.ok(context.segments.filter(s=>s.kind==='shelf').every(s=>s.refs.length===0))
  assert.ok(life.decisionTraces().at(-1).refs.every(r=>!['f','ap'].includes(r.id)&&!String(r.id).startsWith('phrase-')))
  const auto=await add('月亮偷懒','月亮广播')
  const prompt=await life.captureContext('hint','月亮偷懒','private-reply','cat')
  const hints=prompt.segments.filter(s=>s.text.startsWith('只是可选念头'))
  assert.equal(hints.length,1)
  assert.match(hints[0].text,/月亮偷懒.*月亮广播/)
  const emit=async e=>life.tx(s=>{e.seq=++s.cognition.seq;s.events.push(e)})
  await emit(sent('901','今天月亮偷懒'))
  const after=await life.captureContext('used','月亮偷懒','private-reply','cat')
  assert.ok(!after.shelfRefs?.some(r=>r.id===auto.itemId))
  await emit(reply('response','好酷','s901'))
  await life.captureContext('liked','月亮偷懒','private-reply','cat')
  const expiry=pocket().find(e=>e.itemId===auto.itemId).data.expiresAt
  at+=H
  await emit(sent('902','月亮偷懒了'));await emit(reply('again','好酷','s902'))
  await life.captureContext('again','月亮偷懒','private-reply','cat')
  assert.equal(pocket().find(e=>e.itemId===auto.itemId).data.expiresAt,expiry)
  const publicContext=await life.captureContext('public','月亮偷懒','public-comment','browse')
  assert.ok(!publicContext.segments.some(s=>s.kind==='shelf'&&s.text.includes('月亮偷懒')))
  console.log('PASS pocket capacity, TTL, receipts/feedback, tombstones, echo matching/noise/aggregation, private-only decisions, bounded mood and isolated context')
}finally{fs.rmSync(temp,{recursive:true,force:true})}
