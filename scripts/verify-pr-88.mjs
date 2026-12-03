#!/usr/bin/env node
// 用法：node scripts/verify-pr-88.mjs [已合入 #88 的仓库根目录]
// 完全离线：复制 tools/ 到临时目录，伪造凭据与删除接口，不访问真实账号。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'

if (process.argv.includes('--help') || process.argv.includes('-h')) {
  console.log('用法：node scripts/verify-pr-88.mjs [已合入 #88 的仓库根目录]')
  process.exit(0)
}
if (process.argv.length > 3) throw Error('参数过多；请只指定一个仓库根目录')
const repositoryRoot = path.resolve(process.argv[2] ?? fileURLToPath(new URL('../', import.meta.url)))
const required = ['tools/commands/comment-del.mjs', 'tools/commands/diary.mjs', 'tools/lib/paths.mjs']
const missing = required.filter(file => !fs.existsSync(path.join(repositoryRoot, file)))
if (missing.length) throw Error('缺少验收文件：' + missing.join('、'))

const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'whale-pr88-'))
const fixtureRoot = path.join(temporary, 'repo')
const write = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text) }
const logFor = home => path.join(home, 'dsh', 'whale-log.jsonl')
const run = (home, code, mode) => {
  // 模拟宿主已经初始化好的 DSH_HOME；脚本不负责创建宿主根目录。
  fs.mkdirSync(path.join(home, 'dsh'), { recursive: true })
  const result = spawnSync(process.execPath, [
    '--unhandled-rejections=strict',
    path.join(fixtureRoot, 'tools', 'commands', 'comment-del.mjs'),
    '--oid', '123', '--rpid', '456', '--bvid', 'BV1xx411c7XX', mode,
  ], {
    encoding: 'utf8', timeout: 20000, windowsHide: true,
    env: { ...process.env, USERPROFILE: home, HOME: home, DSH_HOME: path.join(home, 'dsh'), PR88_CODE: String(code) },
  })
  return result
}

try {
  fs.cpSync(path.join(repositoryRoot, 'tools'), path.join(fixtureRoot, 'tools'), { recursive: true })
  write(path.join(fixtureRoot, 'tools', 'lib', 'traffic.mjs'), `
export async function guardedFetch() {
  return { status: 200, json: async () => ({ code: Number(process.env.PR88_CODE), message: 'offline fixture' }) }
}
`)
  const guard = path.join(temporary, 'offline-guard.mjs')
  write(guard, "globalThis.fetch=async()=>{throw Error('NETWORK_FORBIDDEN')}\n")
  const source = fs.readFileSync(path.join(fixtureRoot, 'tools', 'commands', 'comment-del.mjs'), 'utf8')
  assert.match(source, /kind:\s*['"]comment-del['"]/, '当前仓库尚未合入 #88；请传入候选合入目录')

  const dryHome = path.join(temporary, 'dry')
  write(path.join(dryHome, '.bili-ai', 'credentials.json'), JSON.stringify({ sessdata: 'fake', bili_jct: 'fake', buvid3: 'fake' }))
  const dry = run(dryHome, 0, '--dry')
  assert.equal(dry.status, 0, dry.stdout + dry.stderr)
  assert.equal(fs.existsSync(logFor(dryHome)), false, '--dry 不应写日志')
  console.log('PASS #88 dry 不写 whale-log.jsonl')

  const failedHome = path.join(temporary, 'failed')
  write(path.join(failedHome, '.bili-ai', 'credentials.json'), JSON.stringify({ sessdata: 'fake', bili_jct: 'fake', buvid3: 'fake' }))
  const failed = run(failedHome, -404, '--go')
  assert.equal(failed.status, 1, failed.stdout + failed.stderr)
  assert.equal(fs.existsSync(logFor(failedHome)), false, '删除失败不应写日志')
  console.log('PASS #88 删除失败不写 whale-log.jsonl')

  const successHome = path.join(temporary, 'success')
  write(path.join(successHome, '.bili-ai', 'credentials.json'), JSON.stringify({ sessdata: 'fake', bili_jct: 'fake', buvid3: 'fake' }))
  const success = run(successHome, 0, '--go')
  assert.equal(success.status, 0, success.stdout + success.stderr)
  const lines = fs.readFileSync(logFor(successHome), 'utf8').trim().split(/\r?\n/)
  assert.equal(lines.length, 1)
  const event = JSON.parse(lines[0])
  assert.equal(event.kind, 'comment-del')
  assert.equal(event.target, '456')
  assert.match(event.note, /oid=123/)
  assert.match(event.note, /bvid=BV1xx411c7XX/)
  assert.ok(Number.isFinite(Date.parse(event.at)))
  console.log('PASS #88 删除成功追加一条 comment-del，字段与时间戳完整')

  const tail = spawnSync(process.execPath, [
    '--unhandled-rejections=strict', '--import', pathToFileURL(guard).href,
    path.join(fixtureRoot, 'tools', 'bili.mjs'), 'diary', 'tail', '--n', '20',
  ], {
    encoding: 'utf8', timeout: 20000, windowsHide: true,
    env: { ...process.env, USERPROFILE: successHome, HOME: successHome, DSH_HOME: path.join(successHome, 'dsh'), BILI_WHALE_CONFIG: path.join(successHome, 'config.json') },
  })
  assert.equal(tail.status, 0, tail.stdout + tail.stderr)
  assert.match(tail.stdout, /comment-del/)
  assert.match(tail.stdout, /456/)
  console.log('PASS #88 diary tail 在无新事件流时仍读取同一 whale-log.jsonl')
  console.log('PR #88 PASS: 4 groups; network and real credentials untouched')
} finally {
  fs.rmSync(temporary, { recursive: true, force: true })
}
