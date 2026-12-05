import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {createLifeStore} from '../tools/lib/life-store.mjs'
import {createShelfStore} from '../tools/lib/shelf-store.mjs'

const home=fs.mkdtempSync(path.join(os.tmpdir(),'whale-shelf-'))
let at=Date.parse('2026-12-05T15:59:00Z')
const clock=()=>at
const options={dshHome:home,account:'1',owner:'2',now:clock,config:{affect:{enabled:false}}}
const life=createLifeStore(options)
const shelf=life.shelf
const frame={itemId:'frame-1',opId:'select-frame',kind:'frame',scope:'private',sourceRefs:['video-read-1'],
  data:{assetId:'asset-1',bv:'BV1234567890',p:1,timeSec:2.5,why:'特别的窗影'}}
const replace=fs.renameSync
let heavyWrites=0,crash=true
try{
  fs.renameSync=(src,dest)=>{
    if(['checkpoint.json','state.json'].includes(path.basename(dest)))heavyWrites++
    if(crash&&dest===path.join(shelf.dir,'view.json')){crash=false;throw Error('simulated interruption')}
    return replace(src,dest)
  }
  await assert.rejects(shelf.append(frame),/interruption/)
  const reopened=createLifeStore(options).shelf
  const stored=reopened.readView().items[0]
  assert.equal(stored.data.why,frame.data.why)
  const replay=await reopened.append(frame)
  assert.equal(replay.eventId,stored.eventId)
  await assert.rejects(reopened.append({...frame,data:{...frame.data,why:'不同动作'}}),/opId/)
  at+=120000
  const haunt={itemId:'shop',opId:'visit',scope:'public',kind:'haunt',data:{target:'面馆',note:'晚点开门'}}
  const pair=await Promise.all([shelf.append(haunt),reopened.append(haunt)])
  assert.equal(pair[0].eventId,pair[1].eventId)
  const segments=fs.readdirSync(path.join(shelf.dir,'segments'))
  assert.equal(segments.length,2)
  assert.ok(segments.some(x=>x.includes('2026-12-06')))
  assert.deepEqual(shelf.readView({scene:'public-comment'}).items.map(x=>x.itemId),['shop'])
  assert.equal(shelf.history({scene:'public-comment'}).length,1)
  for(const [account,owner] of [['3','2'],['1','3']]){
    assert.equal(createShelfStore({baseDir:life.dir,account,owner}).history().length,0)
  }
  for(let i=0;i<4;i++)await shelf.append({itemId:'word'+i,opId:'p'+i,kind:'pocket',scope:'private',
    data:{phrase:'口头禅'+i,source:'video',why:'好玩',expiresAt:at+1000,status:'active'}})
  assert.equal(shelf.readView().items.filter(e=>e.kind==='pocket').length,3)
  at+=1001
  assert.equal(shelf.readView().items.filter(e=>e.kind==='pocket').length,0)
  const appointment={itemId:'later',opId:'make',kind:'appointment',scope:'private',data:{dueAt:at+60000,target:'BV1234567890',note:'回来看看',status:'pending'}}
  await shelf.append(appointment)
  const edits=await Promise.allSettled(['done','cancel'].map((id,i)=>shelf.append({...appointment,opId:id,
    expectedVersion:1,data:{...appointment.data,status:i?'cancelled':'completed'}})))
  assert.equal(edits.filter(x=>x.status==='fulfilled').length,1)
  fs.unlinkSync(path.join(shelf.dir,'view.json'))
  assert.deepEqual(shelf.readView().items.map(e=>e.itemId),['frame-1','shop'])
  assert.equal(heavyWrites,0)
  assert.ok(!fs.existsSync(life.file))

  const snapshot=await life.captureContext('task','窗影','private-reply','session')
  assert.match(snapshot.text,/特别的窗影/)
  assert.ok(snapshot.shelfRefs.every(r=>r.namespace==='shelf'))
  assert.equal(Array.from(snapshot.text).length,snapshot.budget.used)
  const publicSnapshot=await life.captureContext('other','窗影','public-comment','public-session')
  assert.ok(!publicSnapshot.text.includes('特别的窗影'))
  for(const f of [life.file,path.join(life.dir,'checkpoint.json')]){
    const raw=fs.readFileSync(f,'utf8')
    for(const detail of ['特别的窗影','asset-1','frame-1',stored.eventId])assert.ok(!raw.includes(detail))
  }
  assert.ok(fs.readdirSync(path.join(shelf.dir,'deliveries')).length>=1)
  console.log('PASS Beijing segments, replay, concurrent idempotency/CAS, isolation, finite DTO, zero life writes and side-only trace')
}finally{fs.renameSync=replace;fs.rmSync(home,{recursive:true,force:true})}
