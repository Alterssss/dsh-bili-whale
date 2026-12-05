#!/usr/bin/env node
// 窗台 CLI：精选帧转正、个人预约、改期/划掉/结案/查看。
// 不给模型暴露路径：所有操作都通过 life.dir 与 shelf-store 完成。
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { config } from '../lib/config.mjs'
import { lifeStore } from '../lib/life-runtime.mjs'
import { promoteFrame, resolveFrameAsset, cleanupFrameAlbum } from '../lib/video-frames.mjs'
import { createSelfSchedule, parseWhen } from '../../lib/self-schedule.js'
import { addPocketPhrase } from '../lib/pocket.mjs'

const uid = () => crypto.randomUUID()
const die = (msg, code = 2) => { console.error(msg); process.exit(code) }
const argv = process.argv.slice(2)
const cmd = argv[0]
if (!['save-frame', 'pocket-add', 'appoint', 'snooze', 'drop', 'done', 'list'].includes(cmd)) {
  die('用法: shelf save-frame --bv <BV> --path <帧> --time <秒> --why "<理由>" [--p 1]' + String.fromCharCode(10) +
      '      shelf pocket-add --phrase "<原话>" --source "<出处>" --why "<理由>"' + String.fromCharCode(10) +
      '      shelf appoint --when "<时间>" --target "<BV或话题>" --note "<纸条>" [--frame <assetId>]' + String.fromCharCode(10) +
      '      shelf snooze <itemId> --when "<时间>" | shelf drop <itemId> | shelf done <itemId> | shelf list')
}
const opt = {}
const positional = []
for (let i = 1; i < argv.length; i += 1) {
  const a = argv[i]
  if (a.startsWith('--')) {
    const key = a.slice(2)
    const next = argv[i + 1]
    if (next !== undefined && !next.startsWith('--')) { opt[key] = next; i += 1 } else opt[key] = true
  } else positional.push(a)
}
const cfg = config()
const life = lifeStore(cfg)
if (!life.shelf) die('life.shelf 不可用：需要先启用生命/认知模块', 3)
const schedule = createSelfSchedule({ dir: life.dir })
const latest = itemId => (life.shelf.history({ scene: 'private-reply', limit: 100 }) ?? []).find(e => e.itemId === itemId) ?? null

async function append(kind, itemId, data) {
  const prev = latest(itemId)
  const event = await life.shelf.append({
    kind, scope: 'private', itemId, opId: uid(),
    expectedVersion: prev?.itemVersion ?? 0, data, sourceRefs: [],
  })
  return { event, version: event.itemVersion }
}

function requireOpt(key) {
  if (!opt[key] || opt[key] === true) die(`缺少 --${key}`)
  return String(opt[key])
}

try {
  if (cmd === 'save-frame') {
    const bv = requireOpt('bv')
    if (!/^BV[0-9A-Za-z]{10}$/.test(bv)) die('--bv 需要有效 BV 号')
    const file = path.resolve(requireOpt('path'))
    if (!fs.existsSync(file)) die('单帧文件不存在：' + file)
    const timeSec = Number(required('time', '--time'))
    if (!Number.isFinite(timeSec) || timeSec < 0) die('--time 需要秒数')
    const p = Number(opt.p ?? 1)
    if (!Number.isSafeInteger(p) || p < 1) die('--p 需要正整数')
    const why = requireOpt('why')
    const asset = promoteFrame({ root: life.dir, bv, sourcePath: file, timeSec, why })
    const cleanup = cleanupFrameAlbum({ root: life.dir, protectedAssetIds: schedule.protectedAssetIds() })
    await append('frame', 'frame:' + asset.assetId, {
      assetId: asset.assetId, bv, p, timeSec, why,
    })
    console.log(JSON.stringify({ ok: true, command: 'save-frame', assetId: asset.assetId, path: asset.path, timeSec, cleanup }))
  } else if (cmd === 'pocket-add') {
    const phrase = requireOpt('phrase'), source = requireOpt('source'), why = requireOpt('why')
    const result = await addPocketPhrase(life, { phrase, source, why })
    console.log(JSON.stringify({ ok: true, command: 'pocket-add', result }))
  } else if (cmd === 'appoint') {
    const when = parseWhen(requireOpt('when'))
    const target = requireOpt('target')
    const note = requireOpt('note')
    const frameAssetId = opt.frame && opt.frame !== true ? String(opt.frame) : null
    if (frameAssetId) resolveFrameAsset({ root: life.dir, assetId: frameAssetId })
    const itemId = 'appt:' + uid()
    const item = schedule.add({ itemId, dueAt: when.dueAt, target, note, frameAssetId, whenText: when.text })
    try {
      await append('appointment', itemId, { dueAt: when.dueAt, target, note, status: 'pending' })
    } catch (e) {
      schedule.drop(itemId)
      throw e
    }
    console.log(JSON.stringify({ ok: true, command: 'appoint', itemId, dueAt: when.dueAt, dueAtText: new Date(when.dueAt).toISOString(), fuzzy: when.fuzzy, target, note, frameAssetId }))
  } else if (['snooze', 'drop', 'done'].includes(cmd)) {
    const itemId = positional[0]
    if (!itemId) die('需要 itemId')
    const cur = schedule.list({ includeDone: true }).find(x => x.itemId === itemId)
    const shelfItem = latest(itemId)
    if (!cur && !shelfItem) die('预约不存在', 4)
    if (cmd === 'snooze') {
      const when = parseWhen(requireOpt('when'))
      schedule.snooze(itemId, { dueAt: when.dueAt, whenText: when.text })
      const target = shelfItem?.data?.target ?? cur?.target
      const note = shelfItem?.data?.note ?? cur?.note
      if (target && note) await append('appointment', itemId, { dueAt: when.dueAt, target, note, status: 'pending' })
      console.log(JSON.stringify({ ok: true, command: 'snooze', itemId, dueAt: when.dueAt, fuzzy: when.fuzzy }))
    } else {
      if (cmd === 'done') schedule.done(itemId); else schedule.drop(itemId)
      const target = shelfItem?.data?.target ?? cur?.target
      const note = shelfItem?.data?.note ?? cur?.note
      const dueAt = shelfItem?.data?.dueAt ?? cur?.dueAt ?? Date.now()
      if (target && note) await append('appointment', itemId, { dueAt, target, note, status: cmd === 'done' ? 'completed' : 'cancelled' })
      console.log(JSON.stringify({ ok: true, command: cmd, itemId }))
    }
  } else if (cmd === 'list') {
    const items = life.shelf.readView({ scene: 'private-reply' }).items
    const rows = items.map(e => ({
      itemId: e.itemId, kind: e.kind, ...e.data,
      frameAssetId: schedule.list({ includeDone: true }).find(x => x.itemId === e.itemId)?.frameAssetId ?? null,
      itemVersion: e.itemVersion,
    }))
    console.log(JSON.stringify({ ok: true, items: rows }, null, 2))
  }
} catch (e) {
  console.error(e.message)
  process.exitCode = 1
}
function required(key, label) {
  const v = opt[key]
  if (v === undefined || v === true || v === '') die(`${label} 必填`)
  return v
}
