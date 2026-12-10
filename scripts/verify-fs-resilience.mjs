import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {spawnSync} from 'node:child_process'
import {fileURLToPath, pathToFileURL} from 'node:url'
import {atomicWriteText, atomicWriteJson, readTextWithRetry} from '../tools/lib/life-persistence.mjs'
import {createTrafficGuard, RISK_DEFAULTS} from '../tools/lib/traffic.mjs'
import {createSessionDelivery} from '../lib/session-delivery.js'
import {updateDelivery} from '../lib/delivery-state.js'
import {planRequestId} from '../lib/night-trigger.js'
import {acceptedWakePlan, lateWakePlan} from '../lib/scheduler.js'

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'whale-fs-resilience-'))
const file = name => path.join(home, name)
const locked = code => Object.assign(Error('fixture lock'), {code})
async function fault(method, intercept, run) {
  const original = fs[method]
  fs[method] = (...args) => { intercept(...args); return original(...args) }
  try { return await run() } finally { fs[method] = original }
}

try {
  const target = file('atomic.txt')
  atomicWriteText(target, '旧值')
  let attempts = 0
  await fault('renameSync', (_, dest) => {
    if (dest === target && ++attempts < 4) {
      assert.equal(fs.readFileSync(target, 'utf8'), '旧值')
      throw locked('EPERM')
    }
  }, () => atomicWriteText(target, '新值🐋'))
  assert.equal(attempts, 4)
  attempts = 0
  await fault('readFileSync', () => {
    const code = ['EACCES','EBUSY','EPERM'][attempts++]
    if (code) throw locked(code)
  }, () => assert.equal(readTextWithRetry(target), '新值🐋'))
  assert.equal(attempts, 4)
  attempts = 0
  await fault('readFileSync', () => { attempts++; throw locked('ENOENT') },
    () => assert.throws(() => readTextWithRetry(target), {code:'ENOENT'}))
  assert.equal(attempts, 1)
  console.log('PASS atomic text replacement and bounded read retry')

  let sends = 0
  const guard = createTrafficGuard({directory:home, settings:() => RISK_DEFAULTS,
    transport:async () => { sends++; return Response.json({code:0}) }})
  const post = () => guard.fetch('https://api.bilibili.com/fixture', {method:'POST',body:'test=1'})
  await fault('renameSync', (_, dest) => {
    if (sends && dest === file('traffic-state.json')) throw locked('EBUSY')
  }, async () => assert.deepEqual(await (await post()).json(), {code:0}))
  await assert.rejects(post(), /禁止重复发送/)
  assert.equal(sends, 1)
  console.log('PASS returned network receipt and retained duplicate protection')

  const now = Date.now()
  const plan = {action:'wake',windowKey:'test-window',atMs:now-1000,fired:false}
  const id = planRequestId(plan)
  const planFile = file('whale-night.json')
  atomicWriteJson(planFile, plan)
  assert.ok(lateWakePlan(plan, now))
  assert.equal(acceptedWakePlan(home, plan), null)
  updateDelivery(home, id, {status:'accepted',sessionId:'fixture',attempt:'1',startedAt:now,updatedAt:now})
  const recover = () => acceptedWakePlan(home, JSON.parse(readTextWithRetry(planFile)))
  await fault('renameSync', (_, dest) => { if(dest === planFile) throw locked('EPERM') },
    () => assert.throws(() => atomicWriteJson(planFile, recover()), {code:'EPERM'}))
  atomicWriteJson(planFile, recover())
  const settled = JSON.parse(readTextWithRetry(planFile))
  assert.equal(settled.deliveryRequestId,id)
  assert.equal(settled.usedCount[plan.windowKey],1)
  assert.equal(lateWakePlan(settled, now),null)
  console.log('PASS accepted wake recovered from ledger after failed plan settlement')

  const session = file('whale-session.json')
  atomicWriteText(session,'{bad')
  let current
  createSessionDelivery({dshHome:home,sessionId:'clean',now:()=>now,onSession:id=>{current=id}})
  assert.equal(current,'clean')
  assert.equal(readTextWithRetry(session+'.corrupt.'+now),'{bad')
  assert.equal(acceptedWakePlan(home,plan).deliveryRequestId,id)
  console.log('PASS corrupt session backed up, delivery journal preserved')

  const mock = file('offline.mjs')
  atomicWriteText(mock, `import fs from 'node:fs'
import path from 'node:path'
const rename=fs.renameSync
let sent=false
fs.renameSync=(src,dest)=>{
  if(sent && process.env.FAIL_SETTLE==='1' && path.basename(dest)==='checkpoint.json') throw Object.assign(Error('fixture'),{code:'EPERM'})
  if(['dm-quota.json','quota.json'].includes(path.basename(dest))) throw Object.assign(Error('fixture'),{code:'EPERM'})
  return rename(src,dest)
}
globalThis.fetch=async input=>{
  const route=new URL(input).pathname
  if(route.endsWith('/nav'))return Response.json({code:0,data:{isLogin:true,mid:101,uname:'fixture'}})
  if(route.endsWith('/relation'))return Response.json({code:0,data:{attribute:6}})
  if(!route.endsWith('/send_msg'))throw Error('unexpected fixture route')
  sent=true
  fs.appendFileSync(path.join(process.env.DSH_HOME,'send-count'),'1')
  return Response.json({code:0,data:{msg_key:'receipt-1'}})
}`)
  const config = file('config.json')
  atomicWriteJson(config,{self:{mid:'101'},owner:{mid:'202'},life:{draftMode:'direct'}})
  atomicWriteJson(file('.bili-ai/credentials.json'),{sessdata:'fixture',bili_jct:'a'.repeat(32)})
  const env = {...process.env,HOME:home,USERPROFILE:home,DSH_HOME:home,BILI_WHALE_CONFIG:config,
    BILI_TRAFFIC_TEST:'1',NODE_TEST_CONTEXT:'fixture'}
  const cli = (name,args) => spawnSync(process.execPath,['--import',pathToFileURL(mock).href,
    fileURLToPath(new URL('../tools/commands/'+name+'.mjs',import.meta.url)),...args],
    {env,encoding:'utf8',timeout:30000})
  const msg='鲸'.repeat(79)+'🐋'+'水'.repeat(220)
  const dm=cli('dm',['--msg',msg,'--go'])
  assert.equal(dm.status,0,dm.stderr)
  assert.match(dm.stdout,/正文 300 字：.*🐋…/)
  assert.match(dm.stdout,/receipt-1/)
  assert.match(dm.stderr,/dm-quota 记账失败/)
  const long=cli('dm',['--msg',msg+'🐋'+'水'.repeat(200),'--go'])
  assert.equal(long.status,2,long.stderr)
  assert.match(long.stderr,/501 > 500/)
  assert.equal(readTextWithRetry(file('send-count')),'1')
  env.FAIL_SETTLE='1'
  const unsettled=cli('dm',['--msg','另一条测试消息','--go'])
  assert.equal(unsettled.status,0,unsettled.stderr)
  assert.match(unsettled.stderr,/发送回执写盘失败/)
  assert.match(unsettled.stdout,/receipt-1/)
  assert.equal(readTextWithRetry(file('send-count')),'11')
  const quota=cli('quota',['record','--type','comment'])
  assert.equal(quota.status,0,quota.stderr)
  assert.match(quota.stderr,/额度记账失败/)
  console.log('PASS DM and quota CLI preserve success after ledger failure; 500/501 Unicode code points')
} finally { fs.rmSync(home,{recursive:true,force:true}) }
