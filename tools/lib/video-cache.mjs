import fs from 'node:fs'
import path from 'node:path'

// 读视频在 outDir 里留下的东西全是一次性的：原片缓存（*.mp4）、分段残留（.seg-*）、
// 九宫格与字幕图等分析产物（看完即弃，重分析会重新生成）。批量读视频的场景下没有清理
// 机制它们就会线性吃磁盘。读视频入口每次先清一次：超过 maxAgeMs 的可见文件与分段残留
// 直接删除——空间优先于复用，旧缓存被清后同一条视频再分析会重新下载一次。
// 隐藏项不归这里管：.frame-lock 锁文件、.frames-* 临时目录（有独立的 1 小时清理）。
export const VIDEO_CACHE_MAX_AGE_MS = 48 * 60 * 60 * 1000

function sizeOf(full, isDirectory) {
  try {
    if (!isDirectory) return fs.lstatSync(full).size
    let total = 0
    const stack = [full]
    while (stack.length) {
      const dir = stack.pop()
      let list = []
      try { list = fs.readdirSync(dir, { withFileTypes: true }) } catch { continue }
      for (const ent of list) {
        const child = path.join(dir, ent.name)
        if (ent.isDirectory()) stack.push(child)
        else { try { total += fs.lstatSync(child).size } catch {} }
      }
    }
    return total
  } catch { return 0 }
}

export function pruneVideoCache(directory, { maxAgeMs = VIDEO_CACHE_MAX_AGE_MS, now = Date.now() } = {}) {
  const base = path.resolve(directory)
  let list = []
  try { list = fs.readdirSync(base, { withFileTypes: true }) } catch { return { removed: 0, freedBytes: 0, names: [] } }
  const names = []
  let freedBytes = 0
  for (const ent of list) {
    const isCache = (ent.isFile() && !ent.name.startsWith('.')) || (ent.isDirectory() && ent.name.startsWith('.seg-'))
    if (!isCache) continue
    const full = path.join(base, ent.name)
    let stat
    try { stat = fs.lstatSync(full) } catch { continue }
    if (now - stat.mtimeMs < maxAgeMs) continue
    const bytes = sizeOf(full, ent.isDirectory())
    try { fs.rmSync(full, { recursive: true, force: true }) } catch { continue }
    names.push(ent.name)
    freedBytes += bytes
  }
  return { removed: names.length, freedBytes, names }
}
