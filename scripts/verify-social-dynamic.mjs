#!/usr/bin/env node
// 验证：自主动态不再绑「唤醒来 2 小时内」，只要 24h 内有未消费的 video-read 就能建单。
// 纯离线：用假 store + 假 complete，不触网、不读真实数据。
//
//   node scripts/verify-social-dynamic.mjs
import { createSocialWorker } from '../lib/social-worker.js'

let pass = 0, fail = 0
const check = (name, ok, detail = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${name}${detail ? '  ' + detail : ''}`)
  ok ? pass++ : fail++
}

const NOW = Date.parse('2026-11-29T12:00:00+08:00')
const hhmm = (ms) => { const d = new Date(ms); return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0') }
const cfg = {
  self: { mid: '1', name: '鲸鱼' },
  owner: { mid: '2', name: '主人' },
  night: { windows: [{ start: hhmm(NOW - 3600_000), end: hhmm(NOW + 3600_000), wakes: 6 }] },
  life: { enabled: true, paused: false, affect: { enabled: false } },
  chat: { dynamic: true, dynamicChance: 1, dynamicDailyMax: 1, shareReply: false },
  share: { enabled: true, via: 'dm' },
}

function makeState({ events = [], jobs = [], wake = null, notices = [] } = {}) {
  return {
    settings: {
      paused: false, policyRevision: 1, permissionVersion: 1,
      socialWake: wake, socialJobs: jobs, shareReplyInbox: notices, dmBatches: [],
    },
    events,
    drafts: [], pending: {},
    affect: { pendingInitiative: null, share: { value: 0 }, topics: [] },
  }
}

// video-read 事件：10 小时前（远超"唤醒后 2 小时"，但在 24 小时内）
const video = (id, at, origin = 'video') => ({ id, seq: 10, kind: 'video-read', origin, at, text: '看了一条猫片，学了个新词', target: 'BV1test000001' })

async function tickOnce(state, opts = {}) {
  const store = () => ({
    dir: process.env.TEMP,
    contextSnapshot: () => ({ blocked: false, text: '公开上下文' }),
    read: () => state,
    now: () => NOW,
    tx: (fn) => fn(state),
    search: () => [],
  })
  const worker = createSocialWorker({
    store,
    config: () => cfg,
    complete: async () => { throw Object.assign(Error('测试中断'), { code: 'TEST_STOP' }) },
    run: async () => ({ ok: false, err: 'test' }),
    environment: () => ({ busy: false, networkPaused: false }),
    now: () => NOW,
  })
  await worker.tick().catch(() => {})
  return state.settings.socialJobs ?? []
}

// ① 没有 socialWake、只有 10 小时前的 video-read → 应该建单
{
  const state = makeState({ events: [video('v1', NOW - 10 * 3600_000)] })
  const jobs = await tickOnce(state)
  check('没有 socialWake 也能建自主动态单', jobs.length === 1 && jobs[0].kind === 'dynamic', JSON.stringify(jobs.map(j => j.kind)))
  check('任务记下了来源事件', jobs[0]?.source?.id === 'v1', String(jobs[0]?.source?.id))
}

// ② 同一条素材重复 tick → 不重复建单
{
  const state = makeState({ events: [video('v1', NOW - 10 * 3600_000)] })
  await tickOnce(state)
  const jobs2 = await tickOnce(state)
  check('同一素材不会重复建单', jobs2.length === 1, 'jobs=' + jobs2.length)
}

// ③ 超过 24 小时的素材 → 不建单
{
  const state = makeState({ events: [video('v1', NOW - 25 * 3600_000)] })
  const jobs = await tickOnce(state)
  check('超过 24h 的素材不再选', jobs.length === 0, 'jobs=' + jobs.length)
}

// ④ 已经有 video-read 但今天额度用满 → 不建单
{
  const today = new Date(NOW).toISOString().slice(0, 10)
  const done = { id: 'old', kind: 'dynamic', trigger: 'x', at: NOW - 3600_000, status: 'sent', source: { id: 'v0' } }
  const state = makeState({ events: [video('v1', NOW - 3600_000)], jobs: [done] })
  const jobs = await tickOnce(state)
  check('当日额度用满后不再建单', jobs.filter(j => j.kind === 'dynamic').length === 1, 'jobs=' + jobs.length)
}

// ⑤ 没有 video-read → 不建单
{
  const state = makeState({ events: [] })
  const jobs = await tickOnce(state)
  check('没有素材时不建单', jobs.length === 0)
}

// ⑥ origin=tool 的旧事件仍然接受
{
  const state = makeState({ events: [video('v2', NOW - 3 * 3600_000, 'tool')] })
  const jobs = await tickOnce(state)
  check('origin=tool 仍被接受', jobs.length === 1)
}

console.log('')
console.log(`  结果：${pass} 通过 / ${fail} 失败`)
process.exitCode = fail ? 1 : 0
