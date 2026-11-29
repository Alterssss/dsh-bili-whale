#!/usr/bin/env node
// 用法：node scripts/verify-p2-prs.mjs [已合入 #90/#82/#84 的仓库根目录]
// 完全离线：复制 tools/ 到临时目录，替换 API / ffmpeg 边界，不读取真实凭据。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'

if (process.argv.includes('--help') || process.argv.includes('-h')) {
  console.log('用法：node scripts/verify-p2-prs.mjs [已合入 #90/#82/#84 的仓库根目录]')
  process.exit(0)
}
if (process.argv.length > 3) throw Error('参数过多；请只指定一个仓库根目录')

const repositoryRoot = path.resolve(process.argv[2] ?? fileURLToPath(new URL('../', import.meta.url)))
const required = [
  'tools/bili.mjs',
  'tools/commands/bili-watch.mjs',
  'tools/commands/audio.mjs',
  'tools/commands/motion.mjs',
  'tools/commands/memory.mjs',
  'tools/lib/watch-options.mjs',
]
const missing = required.filter(file => !fs.existsSync(path.join(repositoryRoot, file)))
if (missing.length) {
  throw Error('当前目录尚未具备 P2 合入后的文件：' + missing.join('、') + '\n请传入已合入 #90/#82/#84 的仓库根目录。')
}

const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'whale-p2-prs-'))
const fixtureRoot = path.join(temporary, 'repo')
const fixtureTools = path.join(fixtureRoot, 'tools')
const bvid = 'BV1xx411c7XX'
const fixed = `${bvid}-101.mp4`
const legacyOld = `${bvid}-101-2026-01-01T00-00-00-000Z.mp4`
const legacyNew = `${bvid}-101-2026-11-29T06-00-00-000Z.mp4`
const noCid = `${bvid}-2026-11-29T06-00-00-000Z.mp4`
let checks = 0

const write = (file, text) => {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, text)
}
const readJsonLines = file => {
  try { return fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean).map(JSON.parse) } catch { return [] }
}
const pass = message => {
  checks++
  console.log(`PASS ${message}`)
}

try {
  // 只修改临时副本。业务实现、参数解析与 CLI 分发仍来自待验收仓库。
  fs.cpSync(path.join(repositoryRoot, 'tools'), fixtureTools, { recursive: true })

  write(path.join(fixtureTools, 'lib', 'bili-api.mjs'), `
import fs from 'node:fs'
export async function apiGet(input) {
  const url = new URL(input)
  if (process.env.P2_API_LOG) fs.appendFileSync(process.env.P2_API_LOG, JSON.stringify({
    path: url.pathname,
    bvid: url.searchParams.get('bvid'),
    cid: url.searchParams.get('cid'),
    page: url.searchParams.get('p'),
  }) + '\\n')
  if (url.pathname === '/x/web-interface/view') {
    const page = Number(url.searchParams.get('p') ?? 1)
    return { code: 0, data: { cid: page === 1 ? 101 : 202, title: 'P2 offline fixture', duration: 20 } }
  }
  if (url.pathname === '/x/player/playurl') {
    return { code: -404, message: 'OFFLINE_DOWNLOAD_SENTINEL' }
  }
  throw Error('NETWORK_FORBIDDEN: ' + url.pathname)
}
`)
  write(path.join(fixtureTools, 'lib', 'traffic.mjs'), `
export async function guardedFetch() { throw Error('NETWORK_FORBIDDEN: guardedFetch') }
`)
  write(path.join(fixtureTools, 'lib', 'ffmpeg.mjs'), `
export function requireFfmpeg() { return process.execPath }
export function ffmpegPath() { return process.execPath }
export function ffmpegInfo() { return { ok: true, path: process.execPath, version: process.version } }
`)

  const fakeFfmpeg = path.join(temporary, 'fake-ffmpeg.mjs')
  write(fakeFfmpeg, `
import fs from 'node:fs'
const args = process.argv.slice(2)
const at = args.indexOf('-i')
if (process.env.P2_FFMPEG_LOG) fs.appendFileSync(process.env.P2_FFMPEG_LOG, JSON.stringify({
  input: at >= 0 ? args[at + 1] : null,
  args,
}) + '\\n')
const joined = args.join(' ')
if (joined.includes('ebur128')) {
  console.error('[Parsed_ebur128_0 @ fixture] t: 1.0 TARGET:-23 LUFS M: -30.0 S:-30.0 I: -25.0 LUFS')
  console.error('[Parsed_ebur128_0 @ fixture] t: 1.1 TARGET:-23 LUFS M: -20.0 S:-20.0 I: -25.0 LUFS')
}
if (joined.includes('signalstats')) {
  console.log('frame:0 pts:0 pts_time:0.000')
  console.log('lavfi.signalstats.YDIF=1.0')
  console.log('lavfi.signalstats.YAVG=80.0')
  console.log('frame:1 pts:200000 pts_time:0.200')
  console.log('lavfi.signalstats.YDIF=1.0')
  console.log('lavfi.signalstats.YAVG=80.0')
}
`)

  // capture() 原本直接启动 ffmpeg；仅把临时副本的可执行文件调用改成
  // “node fake-ffmpeg.mjs”，保留原参数、输入文件选择、输出解析与退出码。
  for (const command of ['audio', 'motion']) {
    const file = path.join(fixtureTools, 'commands', command + '.mjs')
    const source = fs.readFileSync(file, 'utf8')
    const needle = 'spawnSync(file, args, {'
    assert.ok(source.includes(needle), `${command} 的 capture() 形状已变化，无法注入离线 ffmpeg`)
    write(file, source.replace(needle, 'spawnSync(process.execPath, [process.env.P2_FAKE_FFMPEG_SCRIPT, ...args], {'))
  }

  const guard = path.join(temporary, 'offline-guard.mjs')
  write(guard, "globalThis.fetch = async () => { throw Error('NETWORK_FORBIDDEN: fetch') }\n")
  const apiLog = path.join(temporary, 'api.jsonl')
  const ffmpegLog = path.join(temporary, 'ffmpeg.jsonl')
  const baseEnv = {
    ...process.env,
    DSH_NODE: process.execPath,
    NODE_OPTIONS: `--import=${pathToFileURL(guard).href}`,
    P2_API_LOG: apiLog,
    P2_FFMPEG_LOG: ffmpegLog,
    P2_FAKE_FFMPEG_SCRIPT: fakeFfmpeg,
  }
  delete baseEnv.WHALE_ACTIVITY_DEADLINE

  const cli = (args, dshHome) => {
    const home = path.join(dshHome, 'home')
    fs.mkdirSync(home, { recursive: true })
    return spawnSync(process.execPath, [
      '--unhandled-rejections=strict',
      path.join(fixtureTools, 'bili.mjs'),
      ...args,
    ], {
      encoding: 'utf8',
      env: {
        ...baseEnv,
        USERPROFILE: home,
        HOME: home,
        DSH_HOME: dshHome,
        BILI_WHALE_CONFIG: path.join(dshHome, 'fixture-config.json'),
        WHALE_MEMORY_DIR: path.join(dshHome, 'memory'),
      },
      timeout: 20000,
      windowsHide: true,
      maxBuffer: 1024 * 1024,
    })
  }

  const { watchOptions } = await import(pathToFileURL(path.join(fixtureTools, 'lib', 'watch-options.mjs')).href)
  assert.equal(watchOptions([bvid, '--refresh'], temporary).refresh, true)
  const watchSource = fs.readFileSync(path.join(fixtureTools, 'commands', 'bili-watch.mjs'), 'utf8')
  assert.ok(watchSource.includes('`${bvid}-${cid}.mp4`'), '#90 必须使用 bvid + cid 固定原片名')
  assert.match(watchSource, /!parsed\.refresh/)
  pass('#90 固定原片名与 --refresh 选项')

  const helpHome = path.join(temporary, 'help-home')
  const help = cli(['help'], helpHome)
  assert.equal(help.status, 0, help.stdout + help.stderr)
  const helpLines = help.stdout.split(/\r?\n/)
  for (const command of ['audio', 'motion', 'memory']) {
    assert.ok(helpLines.some(line => line.trim().startsWith(command + ' ')), `help 缺少 ${command}`)
  }
  for (const command of ['audio', 'motion']) {
    const line = helpLines.find(line => line.trim().startsWith(command + ' '))
    assert.match(line, /--bvid <BV>/, `${command} 帮助未公开 --bvid <BV>`)
  }
  pass('audio / motion / memory CLI 注册与 --bvid 帮助')

  const scenarios = [
    {
      name: 'fixed-priority',
      files: { [fixed]: 'fixed-video', [legacyOld]: 'old-video', [`${bvid}-202.mp4`]: 'other-part' },
      expected: fixed,
    },
    {
      name: 'legacy-readonly-fallback',
      files: { [legacyOld]: 'old-video', [legacyNew]: 'new-video' },
      expected: legacyNew,
    },
    {
      name: 'zero-byte-skip',
      files: { [fixed]: '' },
      expected: null,
    },
    {
      name: 'no-cid-never-cross-part',
      files: {
        [noCid]: 'old-main-video',
        [`${bvid}-202.mp4`]: 'other-part',
        [`${bvid}-202-2026-11-29T06-00-00-000Z.mp4`]: 'other-part-legacy',
      },
      expected: null,
    },
  ]

  function snapshot(directory) {
    return Object.fromEntries(fs.readdirSync(directory).sort().map(name => [name, fs.readFileSync(path.join(directory, name)).toString('base64')]))
  }

  for (const command of ['audio', 'motion']) {
    for (const scenario of scenarios) {
      const dshHome = path.join(temporary, 'cases', `${command}-${scenario.name}`)
      const shots = path.join(dshHome, 'shots', 'video')
      fs.mkdirSync(shots, { recursive: true })
      for (const [name, content] of Object.entries(scenario.files)) write(path.join(shots, name), content)
      const before = snapshot(shots)
      write(apiLog, '')
      write(ffmpegLog, '')

      const result = cli([command, '--bvid', bvid, '--json'], dshHome)
      const apiCalls = readJsonLines(apiLog)
      const ffmpegCalls = readJsonLines(ffmpegLog)
      assert.deepEqual(snapshot(shots), before, `${command}/${scenario.name} 修改了只读缓存`)

      if (scenario.expected) {
        assert.equal(result.status, 0, `${command}/${scenario.name}: ${result.stdout}${result.stderr}`)
        const output = JSON.parse(result.stdout)
        assert.equal(output.source, '本地原片')
        assert.equal(output.bvid, bvid)
        assert.ok(ffmpegCalls.length > 0, '本地命中后应进入 fake ffmpeg')
        for (const call of ffmpegCalls) assert.equal(call.input, path.join(shots, scenario.expected))
        assert.ok(!apiCalls.some(call => call.path === '/x/player/playurl'), '本地命中后不得请求下载地址')
      } else {
        assert.equal(result.status, 4, `${command}/${scenario.name} 应跳过缓存并进入离线下载拦截：${result.stdout}${result.stderr}`)
        assert.ok(apiCalls.some(call => call.path === '/x/player/playurl'), '未命中时应尝试原有 DASH 下载分支')
        assert.equal(ffmpegCalls.length, 0, '未命中且下载被拦截时不应运行 ffmpeg')
      }
      pass(`${command} ${scenario.name}`)
    }

    const positionalHome = path.join(temporary, 'cases', `${command}-positional-rejected`)
    write(apiLog, '')
    const positional = cli([command, bvid, '--json'], positionalHome)
    assert.equal(positional.status, 2, positional.stdout + positional.stderr)
    assert.match(positional.stderr, /需要 --bvid/)
    assert.equal(readJsonLines(apiLog).length, 0, '位置参数不得触发元信息请求')
    pass(`${command} 位置参数不冒充 --bvid`)
  }

  const memoryHome = path.join(temporary, 'memory-home')
  const memoryDir = path.join(memoryHome, 'memory')
  write(path.join(memoryDir, 'whale-diary.md'), '# 公开日记\n今天留下一个离线约定。\n')
  write(path.join(memoryDir, 'whale-diary-private.md'), '# 私人日记\n私人约定只留在本地。\n')
  write(path.join(memoryDir, 'account-b', 'whale-memory-index.md'), '# 索引\n另一个账号的资料。\n')

  const stats = cli(['memory', 'stats', '--dir', memoryDir, '--json'], memoryHome)
  assert.equal(stats.status, 0, stats.stdout + stats.stderr)
  assert.equal(JSON.parse(stats.stdout).length, 3)
  const valid = cli(['memory', 'search', '约定', '--dir', memoryDir, '--limit', '1', '--context', '0', '--json'], memoryHome)
  assert.equal(valid.status, 0, valid.stdout + valid.stderr)
  const validHits = JSON.parse(valid.stdout)
  assert.equal(validHits.length, 1)
  assert.match(validHits[0].text, /约定/)
  pass('memory search/stats 分发及 limit=1 / context=0 合法边界')

  const invalidOptions = [
    ['limit', 'abc'], ['limit', '0'], ['limit', '-1'], ['limit', '1.5'],
    ['limit', '9007199254740992'], ['limit'],
    ['context', 'abc'], ['context', '-1'], ['context', '1.5'],
    ['context', '9007199254740992'], ['context'],
  ]
  for (const [name, value] of invalidOptions) {
    const option = [`--${name}`, ...(value === undefined ? [] : [value])]
    const result = cli(['memory', 'search', '约定', '--dir', memoryDir, '--json', ...option], memoryHome)
    assert.equal(result.status, 2, `${name}=${value ?? '<missing>'}: ${result.stdout}${result.stderr}`)
    assert.equal(result.stdout.trim(), '', '非法整数不得输出正常搜索结果')
    assert.match(result.stderr, new RegExp(`--${name}`))
    assert.match(result.stderr, /安全整数/)
  }
  pass('memory --limit / --context 非法与缺省值全部退出 2')

  console.log(`P2 PR OFFLINE PASS: ${checks} groups; audio/motion cache + CLI + memory validation; network forbidden`)
  console.log('未覆盖：真实 B 站请求、真实 ffmpeg、真实 release zip；这些仍需另行验收。')
} catch (error) {
  console.error('FAIL P2 PR offline verification')
  console.error(error?.stack ?? error)
  process.exitCode = 1
} finally {
  fs.rmSync(temporary, { recursive: true, force: true })
}
