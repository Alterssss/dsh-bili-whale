// 她的足迹：只读聚合（shelf + life-store 事件），供 CLI、/足迹 与前端消费。
import fs from 'node:fs'
import path from 'node:path'
import { atomicWriteText } from '../tools/lib/life-persistence.mjs'
import { createSelfSchedule } from './self-schedule.js'

const DAY = 24 * 3600 * 1000
const bjDay = at => new Date(Number(at) + 8 * 3600 * 1000).toISOString().slice(0, 10)
const text = v => String(v ?? '')

export function buildFootprints(life, { days = 7, now = Date.now(), apiPrefix = '/dsh-bili/api' } = {}) {
  const from = now - Math.max(1, Number(days) || 7) * DAY
  const s = typeof life.read === 'function' ? life.read() : {}
  const events = (s.events ?? []).filter(e => e && e.at >= from)
  const view = life.shelf?.readView ? life.shelf.readView({ scene: 'private-reply', at: now }) : { items: [] }
  const history = life.shelf?.history ? life.shelf.history({ scene: 'private-reply', limit: 100 }) : []
  const schedule = createSelfSchedule({ dir: life.dir, now: () => now })
  const links = new Map(schedule.list({ includeDone: true }).map(x => [x.itemId, x]))
  const shelfItems = view.items ?? []
  const frames = shelfItems.filter(e => e.kind === 'frame').map(e => ({
    itemId: e.itemId, assetId: e.data.assetId, bv: e.data.bv, p: e.data.p, timeSec: e.data.timeSec, why: e.data.why, at: e.at,
    thumbUrl: apiPrefix + '/frames/' + e.data.assetId,
  }))
  const appointments = shelfItems.filter(e => e.kind === 'appointment').map(e => ({
    itemId: e.itemId, dueAt: e.data.dueAt, target: e.data.target, note: e.data.note, status: e.data.status,
    frameAssetId: links.get(e.itemId)?.frameAssetId ?? null, at: e.at,
  }))
  const pockets = shelfItems.filter(e => e.kind === 'pocket').map(e => ({ itemId: e.itemId, ...e.data, at: e.at }))
  const haunts = shelfItems.filter(e => e.kind === 'haunt').map(e => ({ itemId: e.itemId, ...e.data, at: e.at }))
  const echoes = shelfItems.filter(e => e.kind === 'echo').map(e => ({ eventId: e.itemId, itemId: e.itemId, at: e.at, rpid: e.data.replyId, reply: e.data.shareText ?? '', text: e.data.shareText ?? '', title: e.data.originalComment ?? '', disposition: e.data.status, ad: false, silenced: e.data.status === 'ignore' }))
  const videos = events.filter(e => e.kind === 'video-read').map(e => ({
    bv: (text(e.target).match(/BV[0-9A-Za-z]{10}/) ?? [])[0] ?? null,
    title: text(e.text).split('\n').find(x => x.trim())?.slice(0, 100) ?? '',
    at: e.at, status: 'read',
  }))
  const comments = events.filter(e => e.kind === 'sent' && e.channel === 'comment').map(e => ({
    text: text(e.text).slice(0, 200), at: e.at, target: e.target ?? null, receipt: e.receipt ?? null,
  }))
  const diaries = events.filter(e => e.kind === 'diary').map(e => ({ at: e.at, scope: e.data?.scope ?? 'public', text: text(e.text).slice(0, 400) }))
  return {
    ok: true, generatedAt: now,
    range: { days: Math.max(1, Number(days) || 7), from, to: now, day: bjDay(now) },
    shelf: { frames, appointments, pockets, haunts },
    videos, comments, diaries, echoes,
    counts: { frames: frames.length, appointments: appointments.length, videos: videos.length, comments: comments.length, diaries: diaries.length, echoes: echoes.length, history: history.length },
  }
}

export function formatCompact(fp, { view = 'all' } = {}) {
  const day = fp.range.day
  const lines = []
  if (view === 'todo') {
    const pend = fp.shelf.appointments.filter(a => a.status === 'pending')
    lines.push(`待办 ${pend.length} 条`)
    for (const a of pend.slice(0, 5)) lines.push(`· ${new Date(a.dueAt).toLocaleString('zh-CN', { hour12: false })} ${a.target}`)
    if (!pend.length) lines.push('· 没有待办')
    return lines.join('\n').slice(0, 280)
  }
  const today = at => bjDay(at) === day
  const vs = fp.videos.filter(v => today(v.at))
  const cs = fp.comments.filter(v => today(v.at))
  const ds = fp.diaries.filter(v => today(v.at))
  lines.push(`今天：看 ${vs.length} · 说 ${cs.length} · 日记 ${ds.length}`)
  if (fp.shelf.frames.length) lines.push(`窗台帧 ${fp.shelf.frames.length} 张`)
  const pend = fp.shelf.appointments.filter(a => a.status === 'pending')
  if (pend.length) lines.push(`待办：${pend.slice(0, 3).map(a => a.target).join('、')}`)
  if (vs.length) lines.push('看了：' + vs.slice(0, 3).map(v => v.bv ?? '?').join(' '))
  if (cs.length) lines.push('说了：' + cs.slice(-2).map(c => c.text.slice(0, 24)).join(' / '))
  return lines.join('\n').slice(0, 280)
}

export function writeFootprints(life, { days = 7, now = Date.now() } = {}) {
  const fp = buildFootprints(life, { days, now })
  const dir = path.join(life.dir, 'footprints')
  fs.mkdirSync(dir, { recursive: true })
  const file = path.join(dir, fp.range.day + '.md')
  const fmt = at => new Date(at).toLocaleTimeString('zh-CN', { hour12: false })
  const lines = [
    `# 她的足迹 · ${fp.range.day}`,
    '',
    `生成：${new Date(now).toLocaleString('zh-CN', { hour12: false })} · 近 ${days} 天`,
    '',
    '## 窗台',
    ...(fp.shelf.frames.length ? fp.shelf.frames.map(f => `- 帧 ${f.assetId} · ${f.bv} · ${f.timeSec}s · ${f.why}`) : ['- 暂无精选帧']),
    ...(fp.shelf.appointments.length ? fp.shelf.appointments.map(a => `- 预约 ${a.status} · ${new Date(a.dueAt).toLocaleString('zh-CN', { hour12: false })} · ${a.target}${a.frameAssetId ? ' · 帧 ' + a.frameAssetId : ''}`) : ['- 暂无预约']),
    '',
    '## 看过的',
    ...(fp.videos.length ? fp.videos.slice(-20).map(v => `- ${fmt(v.at)} ${v.bv ?? ''} ${v.title}`) : ['- 暂无']),
    '',
    '## 说过的',
    ...(fp.comments.length ? fp.comments.slice(-20).map(c => `- ${fmt(c.at)} ${c.text}`) : ['- 暂无']),
    '',
    '## 日记',
    ...(fp.diaries.length ? fp.diaries.slice(-10).map(d => `- ${fmt(d.at)} ${d.text.slice(0, 120)}`) : ['- 暂无']),
    '',
  ]
  atomicWriteText(file, lines.join('\n'))
  return { file, fp }
}
