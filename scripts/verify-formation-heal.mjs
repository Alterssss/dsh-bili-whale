#!/usr/bin/env node
// 验证：归纳（formation）失败自愈 —— 解析容错 + 被截断时缩小批次
//
//   node scripts/verify-formation-heal.mjs
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { parseFormationOutput } from '../lib/formation-worker.js'
import { lifeStore } from '../tools/lib/life-runtime.mjs'

let pass = 0, fail = 0
const check = (name, ok, detail = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${name}${detail ? '  ' + detail : ''}`)
  ok ? pass++ : fail++
}

// ① 解析容错
check('严格 JSON 可解析', parseFormationOutput('{"candidates":[],"relations":[],"summary":"ok"}').summary === 'ok')
check('带代码围栏可解析', parseFormationOutput('```json\n{"candidates":[],"summary":"f"}\n```').summary === 'f')
check('前后有说明文字可解析', parseFormationOutput('结果如下：\n{"candidates":[],"summary":"n"}\n以上。').summary === 'n')
check('带转义引号仍能截取', (() => {
  try {
    const v = parseFormationOutput('前言 {"summary":"他说\\"你好\\""} 后话')
    return v.summary === '他说"你好"'
  } catch { return false }
})())
let threw = null
try { parseFormationOutput('完全没有 JSON') } catch (e) { threw = e.code }
check('完全不是 JSON 时抛 FORMATION_INVALID_JSON', threw === 'FORMATION_INVALID_JSON', String(threw))

// ② 批次收缩（用真实 store：写 6 条事件 → 计划 → 模拟 FINISH_INVALID → 重试应缩到一半）
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'formation-heal-'))
const cfg = { self: { mid: '1', name: '鲸鱼' }, owner: { mid: '2', name: '主人' },
  life: { enabled: true, learningEnabled: true, affect: { enabled: false } },
  listen: { dm: false, comment: false }, diary: { enabled: false } }

const store = lifeStore(cfg, { dshHome: home })
for (let i = 0; i < 6; i++) {
  await store.record('observed', { text: '第 ' + (i + 1) + ' 条观察：今天看到一只猫在窗台上打盹。', origin: 'model', data: { visibility: 'private' } })
}
const job = await store.planFormation({ force: true })
check('能建立归纳作业', !!job?.jobId, 'jobId=' + String(job?.jobId))
check('作业输入 6 条', (job?.input?.events ?? []).length === 6, 'inputs=' + (job?.input?.events ?? []).length)

// 模拟"输出被截断"
await store.failFormationAttempt(job.jobId, job.token, 'extract', {
  code: 'FORMATION_FINISH_INVALID', reason: '宿主文本模型未正常完成', details: { kind: 'max-tokens' },
})
const status = store.learningStatus()
const retryJob = (store.read().cognition?.jobs ?? []).find((j) => j.id === job.jobId)
check('失败后进入 retry_pending', retryJob?.stage === 'retry_pending', 'stage=' + retryJob?.stage)
check('批次上限被压低（≤3）', (retryJob?.inputs ?? []).length <= 3, 'inputs=' + (retryJob?.inputs ?? []).length)
check('learningStatus 记录 extractBatchLimit', Number.isFinite(status.extractBatchLimit), 'limit=' + status.extractBatchLimit)

// 被丢掉的输入必须还留在事件流里（不能丢数据）
const left = (store.read().events ?? []).filter((e) => e.kind === 'observed').length
check('未消费的事件没有被删除', left === 6, 'events=' + left)

fs.rmSync(home, { recursive: true, force: true })
console.log('')
console.log(`  结果：${pass} 通过 / ${fail} 失败`)
process.exitCode = fail ? 1 : 0
