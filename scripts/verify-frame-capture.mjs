#!/usr/bin/env node
// 验证：v1.0.6 单帧时间码、受控相册、assetId 越界拦截、滚动清理、DM 图片校验
//   node scripts/verify-frame-capture.mjs
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  parseFrameLines, validateDmPicture, promoteFrame, resolveFrameAsset, resolveDmPicture,
  cleanupFrameAlbum, cleanupShots,
} from '../tools/lib/video-frames.mjs'

let pass = 0, fail = 0
const check = (name, ok, detail = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${name}${detail ? '  ' + detail : ''}`)
  ok ? pass++ : fail++
}
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'frame-album-'))
const png = path.join(dir, 'source.png')
fs.writeFileSync(png, Buffer.alloc(256, 7))
const bv = 'BV1KAksziEv7'

// ① 时间码解析
{
  const out = [
    '标题: x',
    `FRAME: ${path.join(dir, 'a.jpg')} time=12.500`,
    `FRAME: ${path.join(dir, 'b.jpg')} time=90`,
  ].join('\n')
  const rows = parseFrameLines(out)
  check('FRAME 行解析出 2 条', rows.length === 2, JSON.stringify(rows))
  check('index 从 1 开始', rows[0].index === 1 && rows[1].index === 2)
  check('time 转秒', rows[0].timeSec === 12.5 && rows[1].timeSec === 90)
}

// ② DM 图片校验
{
  check('png 通过', validateDmPicture(png).size === 256)
  const txt = path.join(dir, 'x.txt'); fs.writeFileSync(txt, 'x')
  let badExt = ''
  try { validateDmPicture(txt) } catch (e) { badExt = e.message }
  check('txt 格式被拒', badExt.includes('格式'))
  let missing = ''
  try { validateDmPicture(path.join(dir, 'nope.jpg')) } catch (e) { missing = e.message }
  check('不存在被拒', missing.includes('不存在'))
  const big = path.join(dir, 'big.jpg')
  fs.writeFileSync(big, '')
  fs.truncateSync(big, 10 * 1024 * 1024 + 1)
  let tooBig = ''
  try { validateDmPicture(big) } catch (e) { tooBig = e.message }
  check('超过 10MB 被拒', tooBig.includes('10MB'), tooBig)
}

// ③ 相册转正 / 稳定 assetId / 解析
let first, second
{
  first = promoteFrame({ root: dir, bv, sourcePath: png, timeSec: 12.5, why: '最好看的一格', now: 1000 })
  second = promoteFrame({ root: dir, bv, sourcePath: png, timeSec: 12.5, why: '重复转正', now: 2000 })
  check('assetId 稳定（同一来源）', first.assetId === second.assetId && /^[a-f0-9]{16}$/.test(first.assetId))
  check('图片落在 frames/<BV>/ 下', first.path.startsWith(path.join(dir, 'frames', bv)))
  const resolved = resolveFrameAsset({ root: dir, assetId: first.assetId })
  check('assetId 可解析回原图', resolved.path === first.path && resolved.timeSec === 12.5)
  const viaDm = resolveDmPicture({ root: dir, assetId: first.assetId })
  check('DM 入口可解析 assetId', viaDm.path === first.path)

  let bad = ''
  try { resolveFrameAsset({ root: dir, assetId: '../../evil' }) } catch (e) { bad = e.message }
  check('assetId 格式越界被拒', bad.includes('格式'), bad)

  const idxFile = path.join(dir, 'frames', 'index.json')
  const idx = JSON.parse(fs.readFileSync(idxFile, 'utf8'))
  idx.assets[first.assetId].path = '../../outside.png'
  fs.writeFileSync(idxFile, JSON.stringify(idx))
  let escape = ''
  try { resolveFrameAsset({ root: dir, assetId: first.assetId }) } catch (e) { escape = e.message }
  check('索引路径越界被拒', escape.includes('越界'), escape)
}

// ④ 滚动清理：过期 + 超上限，protected 保留
{
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'frame-clean-'))
  const now = 1_700_000_000_000
  const ids = []
  for (let i = 0; i < 3; i += 1) {
    const asset = promoteFrame({ root, bv, sourcePath: png, timeSec: i + 1, why: 'x', now: now - (3 - i) * 86400000 })
    ids.push(asset.assetId)
  }
  const expired = promoteFrame({ root, bv, sourcePath: png, timeSec: 99, why: 'old', now: now - 20 * 86400000 })
  const result = cleanupFrameAlbum({ root, maxAssets: 2, maxAgeDays: 14, now, protectedAssetIds: [ids[0]] })
  check('过期 asset 被清理', !fs.existsSync(expired.path))
  check('protected 的最老 asset 保留', fs.existsSync(resolveFrameAsset({ root, assetId: ids[0] }).path))
  check('清理返回 removed ≥ 1（protected 挡住超限项）', result.removed >= 1, JSON.stringify(result))
  check('保留清单仍含 protected', result.protected >= 1)
  check('protected 让 kept 允许超过 maxAssets', result.kept === 3, String(result.kept))
  fs.rmSync(root, { recursive: true, force: true })
}

// ⑤ shots 手动滚动清理只删旧文件
{
  const shots = fs.mkdtempSync(path.join(os.tmpdir(), 'shots-clean-'))
  const oldFile = path.join(shots, 'old.jpg'); const newFile = path.join(shots, 'new.jpg')
  fs.writeFileSync(oldFile, 'x'); fs.writeFileSync(newFile, 'y')
  const old = (Date.now() - 20 * 86400000) / 1000
  fs.utimesSync(oldFile, old, old)
  const result = cleanupShots({ dir: shots, maxAgeDays: 14 })
  check('旧 shots 被清、新的保留', !fs.existsSync(oldFile) && fs.existsSync(newFile), JSON.stringify(result))
  fs.rmSync(shots, { recursive: true, force: true })
}

// ⑥ 接线
{
  const src = f => fs.readFileSync(new URL(f, import.meta.url), 'utf8')
  check('bili-watch 输出 FRAME 行', src('../tools/commands/bili-watch.mjs').includes("console.log('FRAME: '"))
  check('debrief 用 --keep-frames', src('../tools/commands/debrief.mjs').includes("'--keep-frames'"))
  check('debrief 暴露 frames', src('../tools/commands/debrief.mjs').includes('framesData = { enabled: true, error: frameError, toolLines, sheet, strip: stripData, frames }'))
  check('dm 使用 validateDmPicture', src('../tools/commands/dm.mjs').includes('validateDmPicture(PIC)'))
}

fs.rmSync(dir, { recursive: true, force: true })
console.log('')
console.log(`  结果：${pass} 通过 / ${fail} 失败`)
process.exitCode = fail ? 1 : 0
