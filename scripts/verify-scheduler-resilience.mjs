#!/usr/bin/env node
// 验证：调度器稳态（唤醒宽限窗 / 冷却来源拆分 / 单飞立即保鲜）
//   node scripts/verify-scheduler-resilience.mjs
// 纯离线：只 import 纯函数，不启动调度器、不读写真实配置。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { lateWakePlan, busyReason, createFreshTrigger, activityScheduleAt } from '../lib/scheduler.js'
import { createFormationWorker } from '../lib/formation-worker.js'

let pass = 0, fail = 0
const check = (name, ok, detail = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${name}${detail ? '  ' + detail : ''}`)
  ok ? pass++ : fail++
}
const here = path.dirname(fileURLToPath(import.meta.url))
const schedulerSrc = fs.readFileSync(path.join(here, '..', 'lib', 'scheduler.js'), 'utf8')
const now = 1_800_000_000_000

// ① 唤醒宽限窗
{
  const missed = { schema: 2, action: 'wake', atMs: now - 5 * 60_000, endsAt: now - 2 * 60_000, fired: false, woke: false, window: '20:00' }
  const late = lateWakePlan(missed, now)
  check('10 分钟内错过的唤醒可补投', !!late && late.atMs === missed.atMs)
  check('补投带 lateDelivery 诊断', late?.lateDelivery?.lateByMs === 5 * 60_000)

  check('11 分钟前的不补投', lateWakePlan({ ...missed, atMs: now - 11 * 60_000 }, now) === null)
  check('已投递的不补投', lateWakePlan({ ...missed, fired: true }, now) === null)
  check('已醒过的不补投', lateWakePlan({ ...missed, woke: true }, now) === null)
  check('skip 计划不走宽限', lateWakePlan({ ...missed, action: 'skip' }, now) === null)
  check('未来计划不走宽限', lateWakePlan({ ...missed, atMs: now + 60_000 }, now) === null)
  check('自定义宽限窗生效', !!lateWakePlan({ ...missed, atMs: now - 4 * 60_000 }, now, 3 * 60_000) === false)
}

// ② 忙碌/冷却来源拆分
{
  check('主人来信优先于一切', busyReason({ ownerBusy: true, working: true, wakeCooldownUntil: now + 60_000, now }) === 'owner-busy')
  check('唤醒冷却单独成因', busyReason({ wakeCooldownUntil: now + 60_000, now }) === 'wake-cooldown')
  check('工作中单独成因', busyReason({ working: true, now }) === 'still-working')
  check('都能动 → null', busyReason({ now }) === null)
  check('冷却过期后不再挡', busyReason({ wakeCooldownUntil: now - 1, now }) === null)
}

// ③ 单飞“立即保鲜”
{
  let calls = []
  const running = createFreshTrigger({
    status: () => ({ status: 'running', stage: 'extract' }),
    paused: () => false,
    tick: async o => { calls.push(o); return { status: 'committed' } },
  })
  const busy = await running()
  check('正在跑 → busy', busy.status === 'busy' && busy.stage === 'extract', JSON.stringify(busy))
  check('busy 时不重入 tick', calls.length === 0)

  const paused = createFreshTrigger({ paused: () => true, tick: async () => ({ status: 'committed' }) })
  check('暂停态 → paused', (await paused()).status === 'paused')

  let seen = null
  const fresh = createFreshTrigger({ tick: async o => { seen = o; return { status: 'committed' } } })
  const result = await fresh()
  check('正常态执行一次', result.status === 'committed')
  check('带 preferFresh 兼容参数', seen?.allowNew === true && seen?.preferFresh === true && seen?.minimumIntervalSec === 0, JSON.stringify(seen))
}

// ③.5 preferFresh 真实透传（GPT P5.6-A 的 formation.tick → planFormation）
{
  let seen = null
  const worker = createFormationWorker({
    complete: Object.assign(async () => ({ action: 'skip' }), { available: () => true }),
    store: () => ({
      read: () => ({ settings: { paused: false } }),
      maintainCognition: async () => {},
      claimReview: async () => null,
      claimFormationRetry: async () => null,
      planFormation: async options => { seen = options; return null },
    }),
    config: () => ({ self: { mid: 1 }, owner: { mid: 2 }, life: { enabled: true, learningEnabled: true } }),
  })
  const result = await worker.tick({ allowNew: true, preferFresh: true, minimumIntervalSec: 0 })
  check('preferFresh 真实透传到 planFormation', seen?.preferFresh === true, JSON.stringify(seen))
  check('形成 tick 无作业时返回 idle', result?.status === 'idle', JSON.stringify(result))
}

// ④ 源码接线（静态约定）
{
    check('scheduler 不再引用裸 COOLDOWN_MS', !/COOLDOWN_MS/.test(schedulerSrc))
    check('唤醒后附加活动冷却 8 分钟', activityScheduleAt(1_000_000, 0) === 1_000_000 + 8 * 60_000)
    check('自主延迟覆盖冷却', activityScheduleAt(1_000_000, 20) === 1_000_000 + 20 * 60_000)
  check('scheduler 记录 late-wake 诊断', schedulerSrc.includes("health.note('late-wake'"))
  check('scheduler 使用 wake-cooldown 原因', schedulerSrc.includes("return 'wake-cooldown'"))
  check('scheduler 暴露 triggerFreshNow', schedulerSrc.includes('triggerFreshNow,'))
  check('busyState 暴露两个冷却源', schedulerSrc.includes('initiativeCooldownUntil'))
  check('立即保鲜写 formation/fresh-now 诊断', schedulerSrc.includes("'fresh-now'"))
  check('主动分享/动态/日记不再吃唤醒冷却', !schedulerSrc.includes('dmBusy||!!sheIsBusy()') && schedulerSrc.includes('function ownerBusyNow()'))
  const indexSrc = fs.readFileSync(path.join(here, '..', 'lib', 'index.js'), 'utf8')
  check('设置页有 fresh-now 路由', indexSrc.includes('/dsh-bili/api/learning/fresh-now') && indexSrc.includes('triggerFreshNow'))
  check('额度用尽时 fresh-now 有明确提示', indexSrc.includes('今日归纳额度已用尽') && indexSrc.includes('daily-limit'))
  check('状态接口统一 freshness 字段', indexSrc.includes('function learningView') && indexSrc.includes('newestUnprocessedAgeMs') && indexSrc.includes('learning: learningView('))
}

console.log('')
console.log(`  结果：${pass} 通过 / ${fail} 失败`)
process.exitCode = fail ? 1 : 0
