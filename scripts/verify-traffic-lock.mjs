#!/usr/bin/env node
// 验证 #93：Windows 下 process.kill(pid,0) 抛 EPERM 时，残留锁仍能被清掉。
// 完全离线：transport 用假的 Response，不触网。
//
//   node scripts/verify-traffic-lock.mjs
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createTrafficGuard } from '../tools/lib/traffic.mjs'

let pass = 0, fail = 0
const check = (name, ok, detail = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${name}${detail ? '  ' + detail : ''}`)
  ok ? pass++ : fail++
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'whale-traffic-lock-'))
const lockFile = path.join(dir, 'traffic-state.json.lock')
const stateFile = path.join(dir, 'traffic-state.json')

const fakeResponse = () => new Response(JSON.stringify({ code: 0, data: { ok: true } }), {
  status: 200,
  headers: { 'content-type': 'application/json' },
})

const makeGuard = (extra = {}) => createTrafficGuard({
  directory: dir,
  transport: async () => fakeResponse(),
  settings: () => ({ minGapMs: 0, readHourly: 1000, readDaily: 1000, writeHourly: 100, writeDaily: 100, writeGapSec: 0, dmGapSec: 0 }),
  sleep: async () => {},
  ...extra,
})

const writeLock = (meta, ageMs) => {
  fs.writeFileSync(lockFile, JSON.stringify(meta))
  const t = new Date(Date.now() - ageMs)
  fs.utimesSync(lockFile, t, t)
}

const clearLock = () => { try { fs.unlinkSync(lockFile) } catch {} }

async function attempt(label, extra) {
  try {
    await makeGuard(extra).fetch('https://api.bilibili.com/x/test-lock', {})
    return 'ok'
  } catch (e) {
    return e?.code === 'BILI_TRAFFIC_PAUSED' || /繁忙|无法检查/.test(String(e?.message)) ? 'blocked' : 'error:' + (e?.code ?? e?.message)
  }
}

// ① 死 pid（ESRCH）→ 立刻清锁
clearLock()
writeLock({ pid: 999999, createdAt: Date.now() }, 500)
check('死 pid 的残留锁能自愈', (await attempt('dead', { lockWaitMs: 800 })) === 'ok')
check('成功后锁文件被释放', !fs.existsSync(lockFile))

// ② Windows 的 EPERM（未知错）+ 锁龄超 120 秒 → 按锁龄强清
clearLock()
writeLock({ pid: 424242, createdAt: Date.now() - 300000 }, 300000)
const originalKill = process.kill
process.kill = () => { throw Object.assign(new Error('operation not permitted'), { code: 'EPERM' }) }
const epermOld = await attempt('eperm-old', { lockWaitMs: 800 })
process.kill = originalKill
check('EPERM + 锁龄 5 分钟 → 强清并通过', epermOld === 'ok', String(epermOld))

// ③ EPERM + 新锁（持锁者可能真的活着）→ 必须等，不许误杀
clearLock()
writeLock({ pid: 424243, createdAt: Date.now() }, 500)
process.kill = () => { throw Object.assign(new Error('operation not permitted'), { code: 'EPERM' }) }
const epermFresh = await attempt('eperm-fresh', { lockWaitMs: 250 })
process.kill = originalKill
check('EPERM + 新锁 → 不误杀，报锁繁忙', epermFresh === 'blocked', String(epermFresh))

// ④ 自己拿着锁（alive）→ 也不许误杀
clearLock()
writeLock({ pid: process.pid, createdAt: Date.now() }, 500)
const alive = await attempt('alive', { lockWaitMs: 250 })
check('活着的持有者 → 不误杀，报锁繁忙', alive === 'blocked', String(alive))

// ⑤ 锁文件损坏且放了 10 秒以上 → 清掉
clearLock()
fs.writeFileSync(lockFile, '{not json')
const t = new Date(Date.now() - 15000)
fs.utimesSync(lockFile, t, t)
check('损坏锁超过 10 秒 → 清掉并通过', (await attempt('broken', { lockWaitMs: 800 })) === 'ok')
check('状态文件已写入', fs.existsSync(stateFile))

fs.rmSync(dir, { recursive: true, force: true })
console.log('')
console.log(`  结果：${pass} 通过 / ${fail} 失败`)
process.exitCode = fail ? 1 : 0
