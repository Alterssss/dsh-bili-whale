// 她自己的预约本（2026-12-05 v1.0.6-2A）
// 独立于 whale-night.json：自我唤醒不污染固定作息，也不套用夜巡宽限窗。
// 预约本体同时写一份到 life.shelf（给足迹/前端看），这里保存 dueAt、frameAssetId 与投递状态。
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { atomicWriteJson, readTextWithRetry } from '../tools/lib/life-persistence.mjs'

const DAY = 24 * 3600 * 1000
const SELF_DAILY_MAX = 2
const SELF_MIN_GAP_MS = 60 * 60 * 1000
const SELF_SLOT_MAX = 3
const JITTER_MS = 10 * 60 * 1000

const bjDay = at => new Date(Number(at) + 8 * 3600 * 1000).toISOString().slice(0, 10)
const uid = () => crypto.randomUUID()

function read(file) {
  try {
    const s = JSON.parse(readTextWithRetry(file))
    if (!s || s.version !== 1 || !Array.isArray(s.items)) throw Error('预约本格式无效')
    return s
  } catch (e) {
    if (e.code === 'ENOENT') return { version: 1, items: [] }
    throw e
  }
}
const save = (file, s) => atomicWriteJson(file, { version: 1, ...s })

export function parseWhen(text, { now = Date.now(), random = Math.random } = {}) {
  const raw = String(text ?? '').trim()
  if (!raw) throw Error('需要 --when 时间')
  if (/^\d+$/.test(raw)) return { dueAt: Number(raw), fuzzy: false, text: raw }
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(raw)) {
    const t = Date.parse(raw)
    if (!Number.isFinite(t)) throw Error('时间无法解析')
    return { dueAt: t, fuzzy: false, text: raw }
  }
  const m = /^(今天|明天)?\s*(?:上午|中午|下午|晚上)?\s*(\d{1,2}):(\d{2})$/.exec(raw)
  if (m) {
    const d = new Date(now)
    if (m[1] === '明天') d.setDate(d.getDate() + 1)
    d.setHours(Number(m[2]), Number(m[3]), 0, 0)
    let dueAt = d.getTime()
    if (dueAt <= now) dueAt += DAY
    return { dueAt, fuzzy: true, text: raw }
  }
  // 模糊口语：默认 2 小时后，创建/改期时一次性加 ±10 分钟抖动并固化
  const jitter = Math.round((random() * 2 - 1) * JITTER_MS)
  return { dueAt: now + 2 * 3600 * 1000 + jitter, fuzzy: true, text: raw, jitterMs: jitter }
}

export function createSelfSchedule({ dir, now = Date.now } = {}) {
  if (!dir) throw Error('缺少 life.dir')
  const file = path.join(dir, 'self-schedule.json')
  const load = () => read(file)
  const active = (s, at = now()) => s.items.filter(x => x.status === 'pending' && x.dueAt > 0 && x.dueAt <= at)

  function list({ includeDone = false } = {}) {
    const s = load()
    return (includeDone ? s.items : s.items.filter(x => x.status === 'pending'))
      .slice().sort((a, b) => (a.dueAt ?? 0) - (b.dueAt ?? 0))
  }

  function add({ itemId = uid(), dueAt, target, note, frameAssetId = null, whenText = '' } = {}) {
    const t = Number(dueAt)
    if (!Number.isFinite(t) || t <= 0) throw Error('dueAt 无效')
    if (!String(target ?? '').trim() || !String(note ?? '').trim()) throw Error('预约需要 target 与 note')
    const s = load()
    const pending = s.items.filter(x => x.status === 'pending')
    if (pending.length >= SELF_SLOT_MAX) throw Object.assign(Error('预约槽位已满（最多 3 条）'), { code: 'SHELF_SLOTS_FULL' })
    if (pending.some(x => x.target === target)) throw Object.assign(Error('已有相同目标的预约'), { code: 'SHELF_DUPLICATE_TARGET' })
    const item = { itemId, dueAt: t, target: String(target).slice(0, 512), note: String(note).slice(0, 512), frameAssetId: frameAssetId || null, whenText: String(whenText || '').slice(0, 120), status: 'pending', createdAt: now(), deliveredAt: null, attempts: 0 }
    s.items.push(item)
    save(file, s)
    return item
  }

  function update(itemId, patch = {}) {
    const s = load()
    const item = s.items.find(x => x.itemId === itemId)
    if (!item) throw Error('预约不存在')
    Object.assign(item, patch, { updatedAt: now() })
    save(file, s)
    return item
  }

  function snooze(itemId, { dueAt, whenText = '' } = {}) {
    const t = Number(dueAt)
    if (!Number.isFinite(t) || t <= 0) throw Error('dueAt 无效')
    return update(itemId, { dueAt: t, whenText, status: 'pending', deliveredAt: null })
  }

  const done = itemId => update(itemId, { status: 'done', doneAt: now() })
  const drop = itemId => update(itemId, { status: 'dropped', droppedAt: now() })

  function protectedAssetIds() {
    return [...new Set(load().items.filter(x => x.status === 'pending' && x.frameAssetId).map(x => x.frameAssetId))]
  }

  function todayCount(at = now()) {
    return load().items.filter(x => x.deliveredAt && bjDay(x.deliveredAt) === bjDay(at)).length
  }

  function lastDeliveredAt() {
    const xs = load().items.filter(x => x.deliveredAt).map(x => x.deliveredAt)
    return xs.length ? Math.max(...xs) : 0
  }

  /**
   * 每次 tick 只认领一条到期预约，四道保险丝全部在落盘前检查。
   * deliver 由 scheduler 提供：bili-whale-self:<itemId> 的共享单飞投递。
   */
  async function tick({ at = now(), busy = false, deliver } = {}) {
    if (busy) return { status: 'busy' }
    if (todayCount(at) >= SELF_DAILY_MAX) return { status: 'daily-limit', remaining: 0 }
    const last = lastDeliveredAt()
    if (last && at - last < SELF_MIN_GAP_MS) return { status: 'interval', waitMs: SELF_MIN_GAP_MS - (at - last) }
    const due = active(load(), at)
    if (!due.length) return { status: 'idle' }
    if (typeof deliver !== 'function') throw Error('缺少 deliver')
    const item = due[0]
    update(item.itemId, { attempts: (item.attempts ?? 0) + 1, lastAttemptAt: at })
    try {
      await deliver(item)
      update(item.itemId, { status: 'delivered', deliveredAt: at, lastError: null })
      return { status: 'delivered', item }
    } catch (e) {
      update(item.itemId, { lastError: String(e.code ?? e.message ?? e).slice(0, 160) })
      return { status: 'deliver-failed', item, error: String(e.message ?? e) }
    }
  }

  return { file, list, active, add, update, snooze, done, drop, protectedAssetIds, todayCount, lastDeliveredAt, tick }
}

export const SELF_SCHEDULE_LIMITS = Object.freeze({ daily: SELF_DAILY_MAX, minGapMs: SELF_MIN_GAP_MS, slots: SELF_SLOT_MAX, jitterMs: JITTER_MS })
