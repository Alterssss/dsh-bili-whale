import fs from 'node:fs'
import crypto from 'node:crypto'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { activityRemaining } from './activity.mjs'
import { atomicWriteJson } from './life-persistence.mjs'

const execute = promisify(execFile)

// ── 三档抽帧策略（2026-12-05 v1.0.6-1C）────────────────────────────────────
// 短视频整片下载（小文件更稳），中视频分段直取（不落整片），长视频默认不抽帧。
export const FRAME_POLICY = Object.freeze({
  shortMaxSec: 180,
  longMaxSec: 900,
  fullDownloadMaxBytes: 80 * 1024 * 1024,
  segmentFrameTimeoutMs: 8000,
  frameBudgetMs: 120_000,
  maxWindowSec: 90,
})

export function frameMode({ duration, sizeBytes = 0, rangeSec = 0, forceFull = false } = {}) {
  const sec = Number(duration)
  if (!Number.isFinite(sec) || sec <= 0) throw Error('视频时长无效')
  if (forceFull) return { mode: 'full', reason: 'forced' }
  if (rangeSec > 0) {
    if (Number(rangeSec) > FRAME_POLICY.maxWindowSec) return { mode: 'skip', reason: 'window-too-long' }
    return { mode: 'segment', reason: 'window' }
  }
  if (sec < FRAME_POLICY.shortMaxSec) {
    if (sizeBytes && Number(sizeBytes) > FRAME_POLICY.fullDownloadMaxBytes) return { mode: 'segment', reason: 'full-over-80mb' }
    return { mode: 'full', reason: 'short' }
  }
  if (sec <= FRAME_POLICY.longMaxSec) return { mode: 'segment', reason: 'medium' }
  return { mode: 'skip', reason: 'long-video' }
}

/** 清掉被 kill 留下的 .frames-*；只动指定目录，默认 1 小时。 */
export function cleanupStaleFrameDirs(directory, { maxAgeMs = 3600_000, now = Date.now() } = {}) {
  const base = path.resolve(directory)
  if (!fs.existsSync(base)) return { removed: 0, names: [] }
  const names = []
  for (const name of fs.readdirSync(base)) {
    if (!name.startsWith('.frames-')) continue
    const full = path.join(base, name)
    let st
    try { st = fs.lstatSync(full) } catch { continue }
    if (!st.isDirectory()) continue
    if (now - st.mtimeMs < maxAgeMs) continue
    try { fs.rmSync(full, { recursive: true, force: true }); names.push(name) } catch { /* 忽略单个 */ }
  }
  return { removed: names.length, names }
}

/** 分段直取：并发固定 3，单帧 8s，最多重试 1 次；允许部分帧成功。 */
export async function segmentFrames({ffmpeg, url, times, directory, duration, uniform=false, run=execute}) {
  let next = 0
  const failed = []
  const frames = []
  const concurrency = 3
  async function worker() {
    while (next < times.length) {
      const index = next++
      const prefix = path.join(directory, 'segment-' + index)
      const start = uniform ? times[index] : Math.max(0, times[index] - 5)
      const filter = uniform ? 'format=yuvj420p' : "select='eq(n,0)+gt(scene,0.1)',format=yuvj420p"
      let success = false
      for (let attempt=0; attempt<2 && !success; attempt++) {
        for (const frame of [1,2]) fs.rmSync(prefix + '-' + frame + '.jpg', {force:true})
        try {
          const remaining = activityRemaining()
          await run(ffmpeg, ['-y','-loglevel','error','-headers','Referer: https://www.bilibili.com/\r\nUser-Agent: Mozilla/5.0\r\n',
            '-ss',start.toFixed(2),'-t',uniform?'1':'10','-i',url,'-an','-vf',filter,
            '-frames:v',uniform?'1':'2','-q:v','2',prefix+'-%d.jpg'],
          {windowsHide:true, timeout:Math.min(FRAME_POLICY.segmentFrameTimeoutMs, remaining ?? FRAME_POLICY.segmentFrameTimeoutMs), maxBuffer:1024*1024})
          const frame = fs.existsSync(prefix+'-2.jpg') ? prefix+'-2.jpg' : prefix+'-1.jpg'
          if (!fs.existsSync(frame) || fs.statSync(frame).size === 0) throw Error('没有生成帧')
          const dest = path.join(directory, 'f'+String(index).padStart(2,'0')+'.jpg')
          fs.renameSync(frame, dest)
          success = true
        } catch { /* 最多重试一次；仍失败就保留其它成功帧 */ }
      }
      if (success) frames.push({ index, timeSec: Number(times[index]), path: path.join(directory, 'f'+String(index).padStart(2,'0')+'.jpg') })
      else failed.push(index)
    }
  }
  await Promise.all(Array.from({length:Math.min(concurrency,times.length)}, worker))
  frames.sort((a, b) => a.index - b.index)
  return { frames, failed, attempted: times.length }
}

// ── 单帧时间码 / 受控相册 / DM 图片校验 ─────────────────────────────────────
// 相册放在调用方给的 root（通常是账号专属 whale-life/<id>）下的 frames/<BV>/，
// 索引只存相对 root 的路径；任何 assetId 都只能解析回这个目录，防路径越界。

const PICTURE_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif'])
const DM_PICTURE_MAX_BYTES = 10 * 1024 * 1024
const ALBUM_MAX_ASSETS = 100
const ALBUM_MAX_AGE_MS = 14 * 24 * 3600 * 1000
const ASSET_ID = /^[a-f0-9]{16}$/
const BV = /^BV[0-9A-Za-z]{10}$/

function inside(base, target) {
  const rel = path.relative(path.resolve(base), path.resolve(target))
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}

function albumRoot(root) { return path.join(root, 'frames') }
function albumIndexFile(root) { return path.join(albumRoot(root), 'index.json') }
function readAlbumIndex(root) {
  try {
    const value = JSON.parse(fs.readFileSync(albumIndexFile(root), 'utf8'))
    if (!value || value.version !== 1 || !value.assets || typeof value.assets !== 'object' || Array.isArray(value.assets)) throw Error('album schema')
    return value
  } catch (error) {
    if (error.code === 'ENOENT') return { version: 1, assets: {} }
    throw Error('相册索引无法读取：' + error.message)
  }
}

export function parseFrameLines(output) {
  const rows = []
  for (const line of String(output ?? '').split('\n')) {
    const m = line.match(/^FRAME:\s*(.+?)\s+time=([0-9]+(?:\.[0-9]+)?)\s*$/)
    if (m) rows.push({ index: rows.length + 1, timeSec: Number(m[2]), path: m[1].trim() })
  }
  return rows
}

export async function extractFrameAt({ ffmpeg, file, timeSec, outPath, run = execute }) {
  const t = Number(timeSec)
  if (!Number.isFinite(t) || t < 0) throw Error('时间码无效')
  fs.mkdirSync(path.dirname(outPath), { recursive: true })
  await run(ffmpeg, ['-y', '-loglevel', 'error', '-ss', t.toFixed(3), '-i', file,
    '-frames:v', '1', '-pix_fmt', 'yuvj420p', '-q:v', '2', outPath], { windowsHide: true, timeout: 30000, maxBuffer: 1024 * 1024 })
  if (!fs.existsSync(outPath) || fs.statSync(outPath).size === 0) throw Error('单帧回抽失败')
  return outPath
}

export function validateDmPicture(file) {
  const input = String(file ?? '').trim()
  if (!input) throw Error('图片路径为空')
  const abs = path.resolve(input)
  let stat
  try { stat = fs.statSync(abs) } catch (error) { throw Error('图片不存在：' + error.message) }
  if (!stat.isFile() || !stat.size) throw Error('图片必须是非空文件')
  const ext = path.extname(abs).toLowerCase()
  if (!PICTURE_EXT.has(ext)) throw Error('图片格式只支持 png/jpg/jpeg/webp/gif')
  if (stat.size > DM_PICTURE_MAX_BYTES) throw Error('图片超过 10MB 上限')
  return { path: abs, size: stat.size, ext }
}

export function promoteFrame({ root, bv, sourcePath, timeSec, why = '', now = Date.now() }) {
  if (!BV.test(String(bv ?? ''))) throw Error('需要有效 BV 号')
  const source = validateDmPicture(sourcePath)
  const t = Number(timeSec)
  if (!Number.isFinite(t) || t < 0) throw Error('时间码无效')
  const base = albumRoot(root)
  const dir = path.join(base, bv)
  fs.mkdirSync(dir, { recursive: true })
  const assetId = crypto.createHash('sha256')
    .update(`${bv}|${t.toFixed(3)}|${path.basename(source.path)}|${source.size}`).digest('hex').slice(0, 16)
  const dest = path.join(dir, assetId + source.ext)
  if (!inside(base, dest)) throw Error('相册路径越界')
  if (!fs.existsSync(dest)) fs.copyFileSync(source.path, dest)
  const index = readAlbumIndex(root)
  index.assets[assetId] = {
    assetId, bv, timeSec: t,
    path: path.relative(path.resolve(root), dest).split(path.sep).join('/'),
    why: String(why ?? '').slice(0, 200), createdAt: now,
  }
  atomicWriteJson(albumIndexFile(root), index)
  return { ...index.assets[assetId], path: dest }
}

export function resolveFrameAsset({ root, assetId }) {
  if (!ASSET_ID.test(String(assetId ?? ''))) throw Error('assetId 格式非法')
  const index = readAlbumIndex(root)
  const entry = index.assets[assetId]
  if (!entry) throw Error('assetId 不存在')
  const resolved = path.resolve(root, entry.path)
  if (!inside(albumRoot(root), resolved)) throw Error('assetId 路径越界')
  if (!fs.existsSync(resolved)) throw Error('assetId 对应文件已不存在')
  return { ...entry, path: resolved }
}

export function resolveDmPicture({ root, assetId }) {
  const entry = resolveFrameAsset({ root, assetId })
  const checked = validateDmPicture(entry.path)
  return { ...entry, path: checked.path, size: checked.size, ext: checked.ext }
}

export function cleanupFrameAlbum({ root, maxAssets = ALBUM_MAX_ASSETS, maxAgeDays = 14, protectedAssetIds = [], now = Date.now() }) {
  const index = readAlbumIndex(root)
  const protectedSet = new Set((protectedAssetIds ?? []).map(String))
  const entries = Object.values(index.assets).sort((a, b) => a.createdAt - b.createdAt)
  const ttl = Math.max(1, Number(maxAgeDays) || 14) * 24 * 3600 * 1000
  const expired = entries.filter(e => now - e.createdAt > ttl)
  const over = entries.slice(0, Math.max(0, entries.length - Math.max(1, Number(maxAssets) || ALBUM_MAX_ASSETS)))
  const drop = new Set([...expired, ...over].map(e => e.assetId))
  let removed = 0
  for (const id of drop) {
    if (protectedSet.has(id)) continue
    const entry = index.assets[id]
    if (!entry) continue
    const file = path.resolve(root, entry.path)
    if (inside(albumRoot(root), file)) { try { fs.rmSync(file, { force: true }) } catch { /* 文件已不在 */ } }
    delete index.assets[id]
    removed += 1
  }
  atomicWriteJson(albumIndexFile(root), index)
  return { removed, kept: Object.keys(index.assets).length, protected: [...drop].filter(id => protectedSet.has(id)).length }
}

/** 手动滚动清理 ~/.dsh/shots；不自动调用，只删指定目录里的旧文件。 */
export function cleanupShots({ dir, maxAgeDays = 14, maxFiles = 0, now = Date.now(), dryRun = false }) {
  const base = path.resolve(dir)
  if (!fs.existsSync(base)) return { removed: 0 }
  const ttl = Math.max(1, Number(maxAgeDays) || 14) * 24 * 3600 * 1000
  const files = []
  const walk = current => {
    for (const name of fs.readdirSync(current)) {
      const full = path.join(current, name)
      let st
      try { st = fs.lstatSync(full) } catch { continue }
      if (st.isDirectory()) walk(full)
      else if (st.isFile()) files.push({ path: full, mtimeMs: st.mtimeMs })
    }
  }
  walk(base)
  let targets = files.filter(f => now - f.mtimeMs > ttl)
  if (maxFiles > 0 && files.length - targets.length > maxFiles) {
    const rest = files.filter(f => !targets.includes(f)).sort((a, b) => a.mtimeMs - b.mtimeMs)
    targets = targets.concat(rest.slice(0, files.length - targets.length - maxFiles))
  }
  if (dryRun) return { removed: 0, dryRun: true, files: targets.map(f => f.path), bytes: targets.reduce((n, f) => n + (fs.existsSync(f.path) ? fs.statSync(f.path).size : 0), 0) }
  let removed = 0
  for (const f of targets) {
    if (!inside(base, f.path)) continue
    try { fs.rmSync(f.path, { force: true }); removed += 1 } catch { /* 忽略单个失败 */ }
  }
  return { removed }
}
