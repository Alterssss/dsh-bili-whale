#!/usr/bin/env node
// 完全离线：所有状态、配置与 CLI 子进程都落在临时 HOME，不读取真实凭据。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'whale-core-smoke-'))
const dshHome = path.join(dir, 'dsh')
const config = {
  self: { mid: '100' },
  owner: { mid: '200' },
  life: { enabled: true, paused: false },
  diary: { enabled: true, push: false },
  notify: { type: 'none' },
}
let now = Date.parse('2026-11-29T06:00:00.000Z')
const clock = () => now

try {
  process.env.USERPROFILE = dir
  process.env.HOME = dir
  process.env.DSH_HOME = dshHome
  process.env.BILI_WHALE_CONFIG = path.join(dir, 'fixture-config.json')
  delete process.env.WHALE_ACTIVITY_DEADLINE
  globalThis.fetch = async () => { throw Error('NETWORK_FORBIDDEN') }

  // 动态导入确保 paths.mjs 也只看到临时 HOME / DSH_HOME。
  const { createLifeStore } = await import('../tools/lib/life-store.mjs')
  const options = { dshHome, account: '100', owner: '200', fullConfig: config, now: clock }
  const life = createLifeStore(options)
  await life.agendaAdd('离线原子写入')
  assert.equal(life.read().agenda[0].text, '离线原子写入')
  assert.ok(life.read().revision >= 1)
  assert.ok(fs.existsSync(life.file))
  assert.ok(fs.existsSync(path.join(life.dir, 'checkpoint.json')))
  assert.deepEqual(fs.readdirSync(life.dir).filter(name => name.endsWith('.tmp')), [])
  const reopened = createLifeStore(options)
  assert.equal(reopened.read().agenda[0].text, '离线原子写入')
  assert.equal(reopened.read().revision, life.read().revision)
  console.log('PASS lifeStore tx read/write, checkpoint reload and atomic files')

  now -= 180000
  const source = await reopened.record('video-read', {
    text: '这是一段离线字幕原文，只用于核心链路验证。',
    origin: 'video',
    target: 'BV1xx411c7XX',
    data: { subtitle: true },
  })
  now += 180000
  const job = await reopened.claimDiaryJob()
  assert.ok(job)
  assert.equal(job.scope, 'public')
  assert.equal(job.status, 'running')
  assert.equal(job.sources[0].id, source.id)
  const raw = JSON.stringify({
    action: 'write',
    text: '今天读到一段离线字幕，顺手把这句话记了下来。',
    quotes: [{ eventId: source.id, text: '离线字幕原文' }],
  })
  assert.equal((await reopened.commitDiaryJob(job, raw)).status, 'committed')
  assert.equal((await reopened.renderDiary()).status, 'rendered')
  assert.equal((await reopened.renderDiary()).status, 'skipped')
  const publicMarkdown = fs.readFileSync(path.join(reopened.dir, 'whale-diary.md'), 'utf8')
  const privateMarkdown = fs.readFileSync(path.join(reopened.dir, 'whale-diary-private.md'), 'utf8')
  assert.match(publicMarkdown, /今天读到一段离线字幕/)
  assert.match(publicMarkdown, new RegExp('diary-event:' + reopened.diaryEntries('public')[0].id))
  assert.doesNotMatch(privateMarkdown, /离线字幕/)
  assert.equal(reopened.diaryStatus().jobs.find(item => item.scope === 'public').status, 'committed')
  console.log('PASS diary queued/running/committed state and derived Markdown rendering')

  const guard = path.join(dir, 'offline-guard.mjs')
  fs.writeFileSync(guard, "globalThis.fetch=async()=>{throw Error('NETWORK_FORBIDDEN')}\n")
  const env = {
    ...process.env,
    USERPROFILE: dir,
    HOME: dir,
    DSH_HOME: dshHome,
    BILI_WHALE_CONFIG: path.join(dir, 'fixture-config.json'),
  }
  delete env.WHALE_ACTIVITY_DEADLINE
  const cli = args => spawnSync(process.execPath, [
    '--unhandled-rejections=strict',
    '--import', pathToFileURL(guard).href,
    path.join(root, 'tools', 'bili.mjs'),
    ...args,
  ], { encoding: 'utf8', env, timeout: 20000, windowsHide: true })
  const help = cli(['help'])
  assert.equal(help.status, 0, help.stdout + help.stderr)
  assert.match(help.stdout, /diary/)
  assert.match(help.stdout, /dynamic/)
  const unknown = cli(['definitely-not-a-command'])
  assert.equal(unknown.status, 2, unknown.stdout + unknown.stderr)
  assert.match(unknown.stderr, /未知命令/)
  console.log('PASS tools/bili.mjs help and unknown-command dispatch offline')
  console.log('CORE SMOKE PASS: 3 groups; network forbidden; temporary HOME=' + dir)
} finally {
  fs.rmSync(dir, { recursive: true, force: true })
}
