#!/usr/bin/env node
// 验证：v1.0.6-2A 跨日三步链（精选帧/自我预约/足迹）
//   node scripts/verify-crossday-shelf.mjs
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createSelfSchedule, parseWhen, SELF_SCHEDULE_LIMITS } from '../lib/self-schedule.js'
import { buildFootprints, formatCompact, writeFootprints } from '../lib/footprints.js'
import { promoteFrame, resolveFrameAsset, cleanupFrameAlbum } from '../tools/lib/video-frames.mjs'
import { stickerHint, getSticker, BUNDLED_STICKER_ROOT } from '../tools/lib/stickers.mjs'

let pass = 0, fail = 0
const check = (name, ok, detail = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${name}${detail ? '  ' + detail : ''}`)
  ok ? pass++ : fail++
}
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crossday-'))
const day1 = Date.parse('2026-12-05T20:00:00+08:00')
const src = path.join(dir, 'frame.png')
fs.writeFileSync(src, Buffer.alloc(128, 3))

// ① 解析模糊时间 + 日界
{
  const p = parseWhen('明天 09:30', { now: day1 })
  check('明天 09:30 解析到次日', p.dueAt > day1 + 12 * 3600_000 && p.fuzzy === true)
  const iso = parseWhen('2026-12-06T09:30:00+08:00', { now: day1 })
  check('ISO 不抖动', iso.fuzzy === false && iso.dueAt === Date.parse('2026-12-06T09:30:00+08:00'))
}

// ② 第 1 天存帧 + 定预约；第 2 天重启认领
let asset, first
{
  asset = promoteFrame({ root: dir, bv: 'BV1KAksziEv7', sourcePath: src, timeSec: 12.5, why: '最好看的一格', now: day1 })
  check('精选帧转正 + 稳定 assetId', /^[a-f0-9]{16}$/.test(asset.assetId) && fs.existsSync(asset.path))
  check('assetId 可回读', resolveFrameAsset({ root: dir, assetId: asset.assetId }).path === asset.path)
  let traversal = ''
  try { resolveFrameAsset({ root: dir, assetId: '../../x' }) } catch (e) { traversal = e.message }
  check('assetId 越界被拒', traversal.includes('格式'))

  const s1 = createSelfSchedule({ dir, now: () => day1 })
  first = s1.add({ itemId: 'appt:1', dueAt: day1 + 60_000, target: 'BV1KAksziEv7', note: '明天接着看', frameAssetId: asset.assetId })
  check('预约落盘', s1.list().length === 1 && first.frameAssetId === asset.assetId)
  check('预约保护活跃帧', s1.protectedAssetIds().includes(asset.assetId))
  const cleaned = cleanupFrameAlbum({ root: dir, maxAssets: 0, protectedAssetIds: s1.protectedAssetIds(), now: day1 + 1000 })
  check('protected 帧不被清理', fs.existsSync(asset.path))

  const s2 = createSelfSchedule({ dir, now: () => day1 + 2 * 60_000 })
  const delivered = []
  const result = await s2.tick({ at: day1 + 2 * 60_000, deliver: async item => { delivered.push(item.itemId) } })
  check('重启后到点认领', result.status === 'delivered' && delivered[0] === 'appt:1', JSON.stringify(result))
  check('认领后不反弹', s2.list().length === 0)
  const again = await s2.tick({ at: day1 + 3 * 60_000, deliver: async item => delivered.push(item.itemId) })
  check('已投递不重复', ['idle','interval'].includes(again.status) && delivered.length === 1, JSON.stringify(again))
}

// ③ 四道保险丝
{
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'self-fuse-'))
  const s = createSelfSchedule({ dir: root, now: () => day1 })
  for (let i = 0; i < 3; i += 1) s.add({ itemId: 'a' + i, dueAt: day1 + (i + 1) * 3600_000, target: 't' + i, note: 'n' + i })
  let full = ''
  try { s.add({ itemId: 'a3', dueAt: day1 + 4 * 3600_000, target: 't3', note: 'n3' }) } catch (e) { full = e.message }
  check('活跃槽位 ≤3', full.includes('槽位'))

  const dedupeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'self-dup-'))
  const dedupe = createSelfSchedule({ dir: dedupeRoot, now: () => day1 })
  dedupe.add({ itemId: 'dup0', dueAt: day1 + 60_000, target: 't0', note: 'first' })
  let dup = ''
  try { dedupe.add({ itemId: 'dup1', dueAt: day1 + 9 * 3600_000, target: 't0', note: 'dup' }) } catch (e) { dup = e.message }
  check('目标去重', dup.includes('相同目标'), dup)

  const busyS = createSelfSchedule({ dir: fs.mkdtempSync(path.join(os.tmpdir(), 'self-busy-')), now: () => day1 })
  busyS.add({ itemId: 'b1', dueAt: day1 + 60_000, target: 'b', note: 'b' })
  const busy = await busyS.tick({ at: day1 + 60_000, busy: true, deliver: async () => {} })
  check('忙碌时顺延', busy.status === 'busy' && busyS.list().length === 1)

  const gapS = createSelfSchedule({ dir: fs.mkdtempSync(path.join(os.tmpdir(), 'self-gap-')), now: () => day1 })
  gapS.add({ itemId: 'g1', dueAt: day1 + 60_000, target: 'g1', note: 'g1' })
  await gapS.tick({ at: day1 + 60 * 60_000, deliver: async () => {} })
  gapS.add({ itemId: 'g2', dueAt: day1 + 90 * 60_000, target: 'g2', note: 'g2' })
  const gap = await gapS.tick({ at: day1 + 90 * 60_000, deliver: async () => {} })
  check('两次间隔 ≥60 分钟', gap.status === 'interval', JSON.stringify(gap))

  const dayS = createSelfSchedule({ dir: fs.mkdtempSync(path.join(os.tmpdir(), 'self-day-')), now: () => day1 })
  for (let i = 0; i < 3; i += 1) dayS.add({ itemId: 'd' + i, dueAt: day1 + (i + 1) * 3600_000, target: 'd' + i, note: 'd' + i })
  await dayS.tick({ at: day1 + 60 * 60_000, deliver: async () => {} })
  await dayS.tick({ at: day1 + 2 * 60 * 60_000, deliver: async () => {} })
  const daily = await dayS.tick({ at: day1 + 3 * 60 * 60_000, deliver: async () => {} })
  check('每日自唤醒 ≤2', daily.status === 'daily-limit', JSON.stringify(daily))
  check('限制常量', SELF_SCHEDULE_LIMITS.daily === 2 && SELF_SCHEDULE_LIMITS.minGapMs === 3600_000 && SELF_SCHEDULE_LIMITS.slots === 3)

  const snoozeS = createSelfSchedule({ dir: fs.mkdtempSync(path.join(os.tmpdir(), 'self-snooze-')), now: () => day1 })
  snoozeS.add({ itemId: 's1', dueAt: day1 + 60_000, target: 's', note: 's' })
  snoozeS.snooze('s1', { dueAt: day1 + 24 * 3600_000 })
  const old = await snoozeS.tick({ at: day1 + 60_000, deliver: async () => { throw Error('should not') } })
  check('snooze 后旧时刻不投递', old.status === 'idle')
  snoozeS.drop('s1')
  const dropped = await snoozeS.tick({ at: day1 + 25 * 3600_000, deliver: async () => { throw Error('should not') } })
  check('drop 后不反弹', dropped.status === 'idle')
}

// ④ 第 3 天足迹 / 每日 Markdown
{
  const life = {
    dir,
    read: () => ({ events: [
      { id: 'e1', at: day1, kind: 'video-read', target: 'BV1KAksziEv7', text: '视频 A' },
      { id: 'e2', at: day1 + 1000, kind: 'sent', channel: 'comment', target: 'BV1KAksziEv7', text: '一句评论', receipt: '1' },
      { id: 'e3', at: day1 + 2000, kind: 'diary', text: '日记正文', data: { scope: 'private' } },
    ] }),
    shelf: {
      readView: () => ({ items: [
        { itemId: 'frame:x', kind: 'frame', itemVersion: 1, data: { assetId: asset.assetId, bv: 'BV1KAksziEv7', p: 1, timeSec: 12.5, why: '理由' } },
        { itemId: 'appt:1', kind: 'appointment', itemVersion: 1, data: { dueAt: day1 + 60_000, target: 'BV1KAksziEv7', note: '接着看', status: 'pending' } },
      ] }),
      history: () => [],
    },
  }
  const fp = buildFootprints(life, { days: 7, now: day1 + 3000 })
  globalThis.__crossdayFp = fp
  check('足迹聚合帧/预约/看片/评论/日记', fp.shelf.frames.length === 1 && fp.shelf.appointments.length === 1 && fp.videos.length === 1 && fp.comments.length === 1 && fp.diaries.length === 1, JSON.stringify(fp.counts))
  const compact = formatCompact(fp, { view: 'all' })
  check('/足迹 紧凑文本', compact.includes('今天') && compact.includes('窗台帧'), JSON.stringify(compact))
  const todo = formatCompact(fp, { view: 'todo' })
  check('/足迹 待办', todo.includes('待办'))
  const written = writeFootprints(life, { days: 7, now: day1 + 3000 })
  check('每日 Markdown 生成', fs.existsSync(written.file) && fs.readFileSync(written.file, 'utf8').includes('她的足迹'))
}

// ⑤ 前端/命令接线（静态）
{
  const src = f => fs.readFileSync(new URL(f, import.meta.url), 'utf8')
  check('index 暴露 footprints 路由', src('../lib/index.js').includes('/dsh-bili/api/footprints') && src('../lib/index.js').includes('buildFootprints'))
  check('index 暴露 frames 路由 + 400/404', src('../lib/index.js').includes('/dsh-bili/api/frames') && !src('../lib/index.js').includes('/dsh-bili/api/frames/') && src('../lib/index.js').includes('bad ? 400 : 404'))
  check('public-comment 强制 direct', fs.readFileSync(new URL('../tools/lib/expression.mjs', import.meta.url), 'utf8').includes('modeForPrompt'))
  { const pc=fs.readFileSync(new URL('../behavior/public-comment.md', import.meta.url), 'utf8'); check('公开评论纯路人版', pc.includes('彻底收起猫设口癖') && !pc.includes('真人评论中位数')) }
  check('私信提示词含 appoint 与指着画面', fs.readFileSync(new URL('../behavior/private-reply.md', import.meta.url), 'utf8').includes('shelf appoint --when') && fs.readFileSync(new URL('../behavior/private-reply.md', import.meta.url), 'utf8').includes('不要报片名'))
  check('看片提示词含画面细节与不报出处', fs.readFileSync(new URL('../behavior/browse.md', import.meta.url), 'utf8').includes('画面本身') && fs.readFileSync(new URL('../behavior/browse.md', import.meta.url), 'utf8').includes('默认不报片名'))
  check('shelf pocket-add 接线', fs.readFileSync(new URL('../tools/commands/shelf.mjs', import.meta.url), 'utf8').includes('addPocketPhrase') && fs.readFileSync(new URL('../tools/commands/shelf.mjs', import.meta.url), 'utf8').includes('pocket-add'))
  check('footprints frame thumbUrl 契约', globalThis.__crossdayFp.shelf.frames[0].thumbUrl === '/dsh-bili/api/frames/' + asset.assetId)
  check('footprints echoes 数组', Array.isArray(globalThis.__crossdayFp.echoes))
  check('bili.mjs 挂载 shelf/footprints', src('../tools/bili.mjs').includes('commands/shelf.mjs') && src('../tools/bili.mjs').includes('commands/footprints.mjs'))
  check('足迹命令支持裸词与全角斜杠', src('../lib/scheduler.js').includes('0xFF0F') && src('../lib/scheduler.js').includes('?足迹'))
  check('scheduler 有 self channel + /足迹', src('../lib/scheduler.js').includes('bili-whale-self:') && src('../lib/scheduler.js').includes('dm-footprints')) 
  check('自唤醒/回声使用合法 private-main 角色', !/sessionRole: 'private-reply'/.test(src('../lib/scheduler.js')) && /sessionRole: 'private-main'/.test(src('../lib/scheduler.js')))
  check('listenTick 评论回声分流', src('../lib/scheduler.js').includes('reviewCommentEcho') && src('../lib/scheduler.js').includes('echoHits'))
  check('session-delivery 识别 self', src('../lib/session-delivery.js').includes("bili-whale-self:')?'self'"))
}

// 3F 提示词瘦身：重复句不回流，公屏场景优先半句存在
{
  const sch=fs.readFileSync(new URL("../lib/scheduler.js", import.meta.url), "utf8"),sd=fs.readFileSync(new URL("../lib/session-delivery.js", import.meta.url), "utf8")
  check("dm 不再硬编码 dm-batch 详细用法", !sch.includes("dm-batch --file <文件> --task <本次taskId>"))
  check("dm 不再硬编码含糊条件澄清", !sch.includes("含糊条件先澄清，单次要求不固化"))
  check("wake 不再硬编码 comment-digest/life reflect", !sch.includes("结尾 comment-digest --hours 24；特殊感想可life reflect"))
  check("browse 在 via=comment 时跳过 private-recommendation", sd.includes("String(cfg.share?.via??'dm')==='comment'?[]:['private-recommendation']"))
  check("common 场景规则优先半句", fs.readFileSync(new URL("../behavior/common.md", import.meta.url), "utf8").includes("具体场景（如公屏）另有风格规则时以场景规则为准"))
}

// stickerHint 动态目录：缺失静默、存在时带数量与可执行命令
{
  check('stickerHint 缺失目录静默', stickerHint({ root: path.join(dir, 'stickers-missing') }) === '')
  const sroot = path.join(dir, 'stickers-ok')
  fs.mkdirSync(sroot, { recursive: true })
  fs.writeFileSync(path.join(sroot, 'index.json'), JSON.stringify({ stickers: [
    { cn: '开心', mood: 'happy', path: 'a.png' },
    { cn: '无语', mood: 'awkward', path: 'b.png' },
  ] }))
  const hint = stickerHint({ root: sroot })
  check('stickerHint 动态数量与命令', hint.includes('2 张') && hint.includes('stickers list') && hint.includes('stickers get') && hint.includes('dm --pic'))
  const pr = fs.readFileSync(new URL('../behavior/private-reply.md', import.meta.url), 'utf8')
  check('private-reply 不再写死数量且分清 --pic/--asset', !/\b(?:44|42) 张\b/.test(pr) && pr.includes('stickers list') && pr.includes('stickers get') && pr.includes('dm --pic') && pr.includes('dm --asset'))
  const sch = fs.readFileSync(new URL('../lib/scheduler.js', import.meta.url), 'utf8')
  check('普通私信注入 stickerHint', sch.includes("stickers get <ID或情绪名>") && sch.includes("dm --pic <路径>") && sch.includes("短气泡也可单配一张") && sch.includes("dmStickers ? ['', dmStickers]"))
  const bundled = getSticker('开心', { root: BUNDLED_STICKER_ROOT })
  check('内置 stickers 可开箱读取', fs.existsSync(bundled.path) && bundled.path.endsWith('.png'))
}

fs.rmSync(dir, { recursive: true, force: true })
console.log('')
console.log(`  结果：${pass} 通过 / ${fail} 失败`)
process.exitCode = fail ? 1 : 0
