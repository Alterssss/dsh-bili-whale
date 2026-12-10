import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pruneVideoCache, VIDEO_CACHE_MAX_AGE_MS } from '../tools/lib/video-cache.mjs'

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'whale-video-cache-'))
const outDir = path.join(base, 'video')
fs.mkdirSync(outDir, { recursive: true })
const HOUR = 3600_000
// 造文件并把它的时间戳拨回 ageMs 前
const touch = (name, ageMs = 0, size = 1024) => {
  const full = path.join(outDir, name)
  fs.writeFileSync(full, Buffer.alloc(size))
  const t = new Date(Date.now() - ageMs)
  fs.utimesSync(full, t, t)
}

try {
  assert.equal(VIDEO_CACHE_MAX_AGE_MS, 48 * HOUR)

  // 旧原片该删、新原片该留；旧时间戳命名的重复副本同样是缓存，一起清
  touch('BV1old1111111-44250366253.mp4', 72 * HOUR, 5 * 1024 * 1024)
  touch('BV1new2222222-44250366254.mp4', HOUR, 2 * 1024 * 1024)
  touch('BV1old1111111-2026-01-01T00-00-00-000Z.mp4', 96 * HOUR, 1024)

  // 九宫格 / 字幕图也是看完即弃的产物：过期的删，新鲜的留
  touch('BV1old1111111-3x3.jpg', 96 * HOUR)
  touch('BV1old1111111-subs.jpg', 96 * HOUR)
  touch('BV1new2222222-3x3.jpg', HOUR)

  // 分段残留目录：旧目录连锅端并计入释放量，新目录不动
  const staleSeg = path.join(outDir, '.seg-BV1old3333333-20260101')
  fs.mkdirSync(staleSeg)
  fs.writeFileSync(path.join(staleSeg, 's00.mp4'), Buffer.alloc(3 * 1024 * 1024))
  fs.utimesSync(staleSeg, new Date(Date.now() - 72 * HOUR), new Date(Date.now() - 72 * HOUR))
  const freshSeg = path.join(outDir, '.seg-BV1new4444444-20261210')
  fs.mkdirSync(freshSeg)
  fs.writeFileSync(path.join(freshSeg, 's00.mp4'), 'x')

  // 目录不存在不抛错；锁文件等隐藏项一律不碰
  assert.deepEqual(pruneVideoCache(path.join(base, 'nope')), { removed: 0, freedBytes: 0, names: [] })
  fs.writeFileSync(path.join(outDir, '.frame-lock'), '99999')

  const result = pruneVideoCache(outDir)
  assert.equal(result.removed, 5, `应删 5 项，实删 ${result.removed}`)
  assert.equal(fs.existsSync(path.join(outDir, 'BV1new2222222-44250366254.mp4')), true, '48h 内的新原片要留')
  assert.equal(fs.existsSync(path.join(outDir, 'BV1old1111111-44250366253.mp4')), false, '超 48h 的原片要删')
  assert.equal(fs.existsSync(path.join(outDir, 'BV1old1111111-3x3.jpg')), false, '过期的九宫格要删')
  assert.equal(fs.existsSync(path.join(outDir, 'BV1old1111111-subs.jpg')), false, '过期的字幕图要删')
  assert.equal(fs.existsSync(path.join(outDir, 'BV1new2222222-3x3.jpg')), true, '48h 内的九宫格要留')
  assert.equal(fs.existsSync(staleSeg), false, '过期的分段残留目录要删')
  assert.equal(fs.existsSync(freshSeg), true, '48h 内的分段目录要留')
  assert.equal(fs.existsSync(path.join(outDir, '.frame-lock')), true, '锁文件不是清理对象')
  assert.equal(result.freedBytes, 5 * 1024 * 1024 + 3 * 1024 * 1024 + 1024 + 1024 + 1024)
  assert.deepEqual(result.names.slice().sort(), [
    '.seg-BV1old3333333-20260101',
    'BV1old1111111-2026-01-01T00-00-00-000Z.mp4',
    'BV1old1111111-3x3.jpg',
    'BV1old1111111-44250366253.mp4',
    'BV1old1111111-subs.jpg',
  ])

  console.log('PASS video cache prune: stale mp4/grids/seg removed, fresh ones and lock kept, missing dir safe')
  process.exit(0)
} catch (error) {
  console.error('FAIL ' + (error && error.message))
  process.exit(1)
}
