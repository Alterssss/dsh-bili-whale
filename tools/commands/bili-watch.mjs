import { writeTimecode } from '../lib/frame-timecode.mjs'
import { HOME } from '../lib/paths.mjs'
import { downloadVideo } from '../lib/video-download.mjs'
import { segmentFrames, cleanupStaleFrameDirs, frameMode, FRAME_POLICY } from '../lib/video-frames.mjs'
import { watchOptions } from '../lib/watch-options.mjs'
import { pruneVideoCache } from '../lib/video-cache.mjs'
import { guardedFetch as fetch } from '../lib/traffic.mjs'
import { apiGet } from '../lib/bili-api.mjs'
// 让 agent 真"看"视频：取直链 → 下载 → ffmpeg 抽帧拼成一张九宫格 → 输出图片路径（再交给 read_image 看）
//
// 用法: node bili-watch.mjs <BV号> [列x行=3x3] [outDir]
//   --from / --to     只抽这一段（秒数 / 12:34 / 1:02:03）
//   --full-download   强制整片下载后抽帧（默认直链分段取帧，不落原片）
//   --refresh         已有同名原片也重下（配合固定文件名 <bvid>-<cid>.mp4）
//   自动清理: 每次运行先删掉 outDir 里超过 48 小时的东西——原片、九宫格/字幕图、分段残留（隐藏的锁与帧临时目录除外）
//   --uniform         纯等间隔，不做画面变化点吸附
//   --tile N          单格边长（240–1280，默认 720）
//   例: node bili-watch.mjs BV1iLYm6VET3            → 3x3 九宫格
//       node bili-watch.mjs BV1iLYm6VET3 4x4        → 16 格，看得更细
//
// 依赖：ffmpeg（查找顺序见 lib/ffmpeg.mjs：$FFMPEG → PATH → bin/ → ~/.dsh/bili-whale/bin → 本机剪映）
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from '../lib/capture.mjs'
import { requireFfmpeg } from '../lib/ffmpeg.mjs'
import { dshPath } from '../lib/paths.mjs'


let FFMPEG
try { FFMPEG = requireFfmpeg() } catch (e) { console.error(String(e.message)); process.exit(2) }
const rawArgs = process.argv.slice(2)
const KEEP_FRAMES = rawArgs.includes('--keep-frames')
const watchArgs = rawArgs.filter((arg) => arg !== '--keep-frames')
let parsed
try { parsed = watchOptions(watchArgs, dshPath('shots','video')) } catch(e) { console.error(e.message); process.exit(2) }
const {bvid,grid,outDir,tile:TILE} = parsed
if (!bvid) { console.error('用法: node bili-watch.mjs <BV号> [列x行=3x3] [outDir] [--from 8:10] [--to 10:00] [--full-download] [--refresh] [--uniform] [--tile 720]'); process.exit(2) }
const [cols, rows] = grid.split('x').map(Number)
if (!Number.isInteger(cols) || !Number.isInteger(rows) || cols < 1 || rows < 1 || cols * rows > 64) { console.error('格子格式应是 3x3 这样'); process.exit(2) }
const N = cols * rows

const cred = JSON.parse(fs.readFileSync(path.join((HOME), '.bili-ai', 'credentials.json'), 'utf8'))
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
const H = { 'user-agent': UA, referer: 'https://www.bilibili.com/', cookie: `SESSDATA=${cred.sessdata}; bili_jct=${cred.bili_jct}; buvid3=${cred.buvid3}` }

const view = await apiGet(`https://api.bilibili.com/x/web-interface/view?bvid=${bvid}`, H)
if (view.code !== 0) { console.error(`view 失败 code=${view.code} ${view.message}`); process.exit(3) }
const { title, owner } = { ...view.data, owner: view.data.owner?.name }
const cid = view.data.pages?.[0]?.cid ?? view.data.cid
const duration = Number(view.data.pages?.[0]?.duration ?? view.data.duration)
if (!Number.isFinite(duration) || duration <= 0) { console.error('视频时长无效'); process.exit(3) }
const start = parsed.fromSec ?? 0
const end = Math.min(parsed.toSec ?? duration, duration)
const span = end - start
const ranged = parsed.fromSec !== undefined || parsed.toSec !== undefined
if (ranged && span < N * 0.5) {
  console.error('时间段为空或太短，请调整 --from / --to 或缩小格子')
  process.exit(2)
}
console.log(`标题: ${title}`)
console.log(`UP: ${owner}   时长: ${duration}s   cid=${cid}`)

// 画质实测（2026-10-14）：html5 + qn=32 会被压到 360p（返回 quality=16，界面小字全糊）；
// 改 platform=pc + qn=80 可拿到 720p（返回 quality=64），依旧是普通 mp4 直链，不必碰 dash。
let p = await apiGet(`https://api.bilibili.com/x/player/playurl?bvid=${bvid}&cid=${cid}&qn=80&fnval=1&platform=pc&high_quality=1`, H)
let source = p.data?.durl?.[0]
if (!source?.url) { console.error(`没拿到直链（code=${p.code} ${p.message ?? ""}）——有些视频要登录或只有 dash 流`); process.exit(4) }
const QN = { 16: '360P', 32: '480P', 64: '720P', 80: '1080P' }
console.log(`实际画质: ${QN[p.data.quality] ?? p.data.quality}`)

const startedAt = Date.now()
const remaining = () => Math.max(0, FRAME_POLICY.frameBudgetMs - (Date.now() - startedAt))
const elapsed = () => Date.now() - startedAt
const summary = (mode, extra = '') => {
  console.log('FRAMES_MODE: ' + mode + (extra ? ' (' + extra + ')' : ''))
  console.log('FRAMES_MS: ' + elapsed())
}

async function main() {
  fs.mkdirSync(outDir, { recursive: true })
  const stale = cleanupStaleFrameDirs(outDir)
  if (stale.removed) console.log(`清理残留帧目录: ${stale.removed}`)
  const cache = pruneVideoCache(outDir)
  if (cache.removed) console.log(`缓存清理: 删除 ${cache.removed} 个超过 48 小时的原片/九宫格/分段残留，释放 ${(cache.freedBytes / 1024 / 1024).toFixed(1)} MB`)
  const lock = path.join(outDir, '.frame-lock')
  let locked = false
  let tmpDir = null
  try {
    try { fs.writeFileSync(lock, String(process.pid), { flag: 'wx' }); locked = true }
    catch (error) {
      if (error.code !== 'EEXIST') throw error
      let age = 0
      try { age = Date.now() - fs.statSync(lock).mtimeMs } catch {}
      if (age < 300_000) { summary('busy', '另一个抽帧进程正在运行'); return 0 }
      fs.rmSync(lock, { force: true })
      fs.writeFileSync(lock, String(process.pid), { flag: 'wx' }); locked = true
    }

    const stamp = new Date().toISOString().replace(/[:.]/g, '-')
    const mp4 = path.join(outDir, `${bvid}-${cid}.mp4`)
    tmpDir = path.join(outDir, '.frames-' + stamp)
    const tmp = tmpDir
    const uniform = Array.from({length: N}, (_, i) => start + ((i + 0.5) * span) / N)
    const times = uniform
    const fmtSec = s => `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(Math.floor(s % 60)).padStart(2, '0')}`
    console.log('时间点  : ' + times.map((v, i) => `${i + 1}=${fmtSec(v)}`).join('  '))
    if (ranged) console.log('格号与时间 ' + times.map((v, i) => `${i + 1}=${fmtSec(v)}`).join('  '))

    // 长视频：没有显式短窗口时绝对不整片下载、也不抽帧。
    let mode = frameMode({ duration, sizeBytes: Number(source?.size) || 0, rangeSec: ranged ? span : 0, forceFull: parsed.fullDownload })
    if (mode.mode === 'skip') {
      console.log('标题: ' + title + '  时长: ' + duration + 's')
      summary('skip', mode.reason)
      if (mode.reason === 'long-video') console.log('（长视频先读文字/字幕/热评；要看画面请用 --from/--to 且窗口 ≤90s）')
      return 0
    }

    // 短视频优先整片下载；若 1080P 体积超 80MB，先降一档，仍超就分段。
    if (mode.mode === 'full' && source?.size > FRAME_POLICY.fullDownloadMaxBytes) {
      try {
        const low = await apiGet(`https://api.bilibili.com/x/player/playurl?bvid=${bvid}&cid=${cid}&qn=32&fnval=1&platform=pc&high_quality=1`, H)
        const lowSource = low.data?.durl?.[0]
        if (lowSource?.url && (!lowSource.size || lowSource.size <= FRAME_POLICY.fullDownloadMaxBytes)) {
          source = lowSource
          console.log('整片 80MB 上限：已降级到 480P 下载')
        } else mode = { mode: 'segment', reason: 'full-over-80mb' }
      } catch { mode = { mode: 'segment', reason: 'full-over-80mb' } }
    }

    fs.mkdirSync(tmp, { recursive: true })
    const frames = []
    let selectedMode = mode.mode

    if (mode.mode === 'full') {
      const expected = Number(source.size) || 0
      const have = fs.existsSync(mp4) ? fs.statSync(mp4).size : 0
      let haveFile = have > 0 && (!expected || have === expected)
      if (!parsed.refresh && haveFile) {
        console.log('复用上次下载: ' + mp4 + ' (' + (have / 1024 / 1024).toFixed(2) + ' MB；--refresh 可强制重下)')
      } else {
        try {
          const result = await downloadVideo(source, mp4, { headers: { 'user-agent': UA, referer: 'https://www.bilibili.com/' }, timeoutMs: Math.max(1000, Math.min(80_000, remaining())) })
          if (result.size > FRAME_POLICY.fullDownloadMaxBytes) { fs.rmSync(mp4, { force: true }); throw Error('下载文件超过 80MB') }
          console.log('已下载: ' + mp4 + ' (' + (result.size / 1024 / 1024).toFixed(2) + ' MB)')
          haveFile = true
        } catch (error) {
          console.log('整片下载失败/超限，回退分段: ' + String(error.message).slice(0, 100))
          selectedMode = 'segment'
        }
      }
      if (haveFile && remaining() > 0) {
        for (let i = 0; i < N; i += 1) {
          if (remaining() <= 0) break
          const dest = path.join(tmp, 'f' + String(i).padStart(2, '0') + '.jpg')
          try {
            execFileSync(FFMPEG, ['-y', '-loglevel', 'error', '-ss', times[i].toFixed(2), '-i', mp4,
              '-frames:v', '1', '-pix_fmt', 'yuvj420p', '-q:v', '2', dest],
              { windowsHide: true, timeout: Math.min(FRAME_POLICY.segmentFrameTimeoutMs, remaining()), maxBuffer: 1024 * 1024 })
            if (fs.existsSync(dest) && fs.statSync(dest).size > 0) frames.push({ index: i, timeSec: times[i], path: dest })
          } catch { /* 单帧失败不拖垮整批 */ }
        }
      }
    }

    if (selectedMode === 'segment' || (mode.mode === 'full' && frames.length === 0)) {
      const result = await segmentFrames({ ffmpeg: FFMPEG, url: source.url, times, directory: tmp, duration, uniform: ranged || process.argv.includes('--uniform') })
      if (result.frames.length) {
        frames.length = 0
        frames.push(...result.frames)
        selectedMode = 'segment'
        console.log('取帧方式: 分段直取，成功 ' + result.frames.length + '/' + N + ' 帧')
      } else if (mode.mode !== 'full') {
        console.log('分段抽帧未取得任何帧')
      }
    }

    if (!frames.length) {
      summary('none', mode.reason || 'no-frames')
      console.log('（未取到画面；不要声称看过画面，可改读字幕/评论/封面）')
      return 0
    }

    // 只保留实际成功的帧，并为拼图重新编号，避免缺格导致 ffmpeg 失败。
    const shown = frames.slice(0, N)
    shown.forEach((frame, index) => fs.copyFileSync(frame.path, path.join(tmp, 'p' + String(index).padStart(2, '0') + '.jpg')))
    const colsOut = Math.min(3, shown.length)
    const rowsOut = Math.ceil(shown.length / colsOut)
    const sheet = shown.length >= 2 ? path.join(outDir, `${bvid}-${stamp}-${colsOut}x${rowsOut}.jpg`) : null
    let sheetOk = false
    if (sheet) {
      try {
        const base = `scale=${TILE}:-1,format=yuvj420p`
        let args
        if (ranged && shown.length === N) {
          const stamps = shown.map(f => fmtSec(f.timeSec))
          const digits = Math.max(...stamps.map(s => s.length))
          stamps.forEach((stamp, i) => writeTimecode(path.join(tmp, 'stamp' + String(i).padStart(2, '0') + '.png'), stamp, digits, { scale: 5, pad: 6 }))
          args = ['-filter_complex', `[0:v]${base}[base];[base][1:v]overlay=W-w-12:H-h-12,tile=${colsOut}x${rowsOut}`]
          args.unshift('-i', path.join(tmp, 'p%02d.jpg'), '-i', path.join(tmp, 'stamp%02d.png'))
          args = ['-y', '-loglevel', 'error', ...args, '-frames:v', '1', sheet]
        } else {
          args = ['-y', '-loglevel', 'error', '-i', path.join(tmp, 'p%02d.jpg'),
            '-vf', `${base},tile=${colsOut}x${rowsOut}`, '-frames:v', '1', sheet]
        }
        execFileSync(FFMPEG, args,
          { windowsHide: true, timeout: Math.min(15_000, remaining()), maxBuffer: 1024 * 1024 })
        sheetOk = fs.existsSync(sheet)
        if (sheetOk) console.log('\nSHEET: ' + sheet)
      } catch (error) { console.log('拼图失败（保留单帧）: ' + String(error.message).slice(0, 80)) }
    }

    if (shown.length >= 2) {
      const subs = path.join(outDir, `${bvid}-${stamp}-subs.jpg`)
      try {
        execFileSync(FFMPEG, ['-y', '-loglevel', 'error', '-i', path.join(tmp, 'p%02d.jpg'), '-vf',
          `crop=iw:ih*0.17:0:ih*0.83,scale=1280:-1,format=yuvj420p,tile=1x${shown.length}`, '-frames:v', '1', subs],
          { windowsHide: true, timeout: Math.min(15_000, remaining()), maxBuffer: 1024 * 1024 })
        if (fs.existsSync(subs)) console.log('SUBS:  ' + subs)
      } catch { /* 字幕条可选 */ }
    }

    if (KEEP_FRAMES) {
      for (const frame of shown) {
        const dest = path.join(outDir, `${bvid}-${stamp}-f${String(frame.index + 1).padStart(2, '0')}.jpg`)
        fs.copyFileSync(frame.path, dest)
        console.log('FRAME: ' + dest + ' time=' + Number(frame.timeSec).toFixed(3))
      }
    }

    summary(shown.length < N ? 'partial' : selectedMode, `${shown.length}/${N} 帧`)
    console.log('（提示：有官方字幕时先跑 `node bili.mjs subtitles <BV>` 更省也更准）')
    return 0
  } finally {
    if (tmpDir) { try { fs.rmSync(tmpDir, { recursive: true, force: true }) } catch {} }
    if (locked) { try { fs.rmSync(lock, { force: true }) } catch {} }
  }
}

const code = await main()
process.exitCode = code
