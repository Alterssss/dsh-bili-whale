#!/usr/bin/env node
// 验证：日记推送诊断（exitCode / 脱敏 stderr / claim 竞态重试）
//   node scripts/verify-diary-push-diag.mjs
// 纯离线：纯函数 + 源码接线检查，不启动 worker、不读真实配置、不发任何消息。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { pushFailureDetail, sanitizePushStderr, shouldRetryDiaryPush } from '../lib/diary-worker.js'

let pass = 0, fail = 0
const check = (name, ok, detail = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${name}${detail ? '  ' + detail : ''}`)
  ok ? pass++ : fail++
}
const here = path.dirname(fileURLToPath(import.meta.url))
const src = f => fs.readFileSync(path.join(here, '..', f), 'utf8')
const workerSrc = src('lib/diary-worker.js')
const stateSrc = src('tools/lib/diary-state.mjs')
const notifySrc = src('tools/commands/notify.mjs')
const schedulerSrc = src('lib/scheduler.js')

// ① 脱敏
{
  check('token 被脱敏', sanitizePushStderr('token=abc123 x').includes('token=***') && !sanitizePushStderr('token=abc123 x').includes('abc123'))
  check('SESSDATA 被脱敏', !sanitizePushStderr('SESSDATA=deadbeef; path=/').includes('deadbeef'))
  check('cookie 被脱敏', sanitizePushStderr('cookie: SESSDATA=zzz').includes('cookie: ***') || sanitizePushStderr('cookie: SESSDATA=zzz').includes('=***'))
  check('普通报错保留', sanitizePushStderr('dm 发送失败：未互关').includes('未互关'))
  check('超长截断', sanitizePushStderr('x'.repeat(3000)).length <= 1200)
}

// ② 失败详情
{
  const d = pushFailureDetail({ ok: false, code: 1, err: 'token=secret 发送失败' })
  check('exitCode 被保留', d?.exitCode === 1)
  check('stderr 被保留且脱敏', d?.stderr?.includes('发送失败') && !d?.stderr?.includes('secret'))
  check('成功不写 detail', pushFailureDetail({ ok: true, code: 0, err: '' }) === null)
}

// ③ claim 竞态重试策略
{
  check('ready 时 exit 20 可重试', shouldRetryDiaryPush({ ok: false, code: 20 }, { status: 'ready' }) === true)
  check('attempted 时不重试（防重复私信）', shouldRetryDiaryPush({ ok: false, code: 20 }, { status: 'attempted' }) === false)
  check('成功不重试', shouldRetryDiaryPush({ ok: true, code: 0 }, { status: 'ready' }) === false)
  check('非 20 不重试', shouldRetryDiaryPush({ ok: false, code: 1 }, { status: 'ready' }) === false)
}

// ④ 源码接线
{
  check('diary-state 存 detail', stateSrc.includes('p.detail=extra?.detail'))
  check('diary-state 提供 rearm', stateSrc.includes('rearmDiaryPush'))
  check('worker 调 finish 时带 detail', workerSrc.includes('finishDiaryPush(result.eventId,status,{detail})'))
  check('worker 用重试策略', workerSrc.includes('shouldRetryDiaryPush'))
  check('notify claim 失败写 stderr', notifySrc.includes('diary push claim failed'))
  check('scheduler 失败写 health note', schedulerSrc.includes("health.note('diary','push-failed'"))
}

console.log('')
console.log(`  结果：${pass} 通过 / ${fail} 失败`)
process.exitCode = fail ? 1 : 0
