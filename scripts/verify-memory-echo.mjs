#!/usr/bin/env node
// 验证：日记 / 深读的只读记忆回响（1–3 条），以及“日记不回灌长期记忆”的单向约束
//
//   node scripts/verify-memory-echo.mjs
//   纯离线：临时 DSH_HOME，不触网。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { lifeStore } from '../tools/lib/life-runtime.mjs'
import { learningKinds } from '../tools/lib/cognition.mjs'
import { queryMemoryEcho } from '../tools/lib/memory-echo.mjs'
import { diaryPrompt } from '../lib/diary-worker.js'

let pass = 0, fail = 0
const check = (name, ok, detail = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${name}${detail ? '  ' + detail : ''}`)
  ok ? pass++ : fail++
}

// ① 单向约束：diary 不在归纳来源里
check('learningKinds 不含 diary', !learningKinds.has('diary'))
check('learningKinds 仍含 received / observed', learningKinds.has('received') && learningKinds.has('observed'))

// ② 真实归纳出一条 private 记忆
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'memory-echo-'))
const cfg = {
  self: { mid: '1', name: '鲸鱼' }, owner: { mid: '2', name: '主人' },
  life: { enabled: true, learningEnabled: true, affect: { enabled: false } },
  listen: { dm: false, comment: false }, diary: { enabled: false },
}
const store = lifeStore(cfg, { dshHome: home })
const sourceText = '我最近总在夜里看猫咪视频，看到猫就停不下来'
const event = await store.ingestOwnerMessage({ text: sourceText, actor: '2', messageId: 'echo-1', channel: 'bili-dm' })
const job = await store.planFormation({ force: true })
const submitted = await store.submitFormation(job.jobId, job.token, {
  candidates: [{
    key: 'f1', subject: 'owner', type: 'fact',
    text: '主人最近常在夜里看猫咪视频',
    sourceIds: [event.id], quotes: [{ eventId: event.id, text: '我最近总在夜里看猫咪视频' }],
    scope: { scenes: ['private-reply', 'private-recommendation'] },
    visibility: 'private', epistemic: 'owner_explicit',
  }],
  relations: [], summary: '主人最近的观看习惯',
})
check('事实候选进入复核', submitted?.status === 'review_pending')
const review = await store.claimReview()
await store.commitFormation(review.jobId, review.token, {
  decisions: [{ key: 'f1', action: 'accept', reason: '主人原话可核对' }], relationDecisions: [],
}, { isolateInvalid: true })
check('记忆已形成', (store.read().memories ?? []).some(m => String(m.text ?? '').includes('猫咪')))

// ③ 回响查询：命中 / 不命中 / 公开场景不可见
const hit = queryMemoryEcho(store, '猫咪 视频 夜里', 'private-reply')
check('私人场景能查到 1 条回响', hit.length === 1, JSON.stringify(hit).slice(0, 120))
check('回响带类型与正文', hit[0]?.type === 'fact' && hit[0]?.text.includes('猫咪'))
const miss = queryMemoryEcho(store, '量子力学 傅里叶变换', 'private-reply')
check('无关查询不硬凑', miss.length === 0)
const publicScene = queryMemoryEcho(store, '猫咪 视频 夜里', 'public-recommendation')
check('私人记忆不进入公开场景', publicScene.length === 0)
check('空查询不返回内容', queryMemoryEcho(store, '   ', 'private-reply').length === 0)
check('最多返回 3 条', queryMemoryEcho(store, '猫咪', 'private-reply', 1).length <= 1)

// ④ 日记提示词：有回响才注入，且不回灌
const echo = [{ type: 'fact', text: '主人最近常在夜里看猫咪视频' }]
const withEcho = diaryPrompt({ scope: 'private', sources: [] }, echo)
const withoutEcho = diaryPrompt({ scope: 'private', sources: [] })
check('有回响时日记提示词包含旧记忆', withEcho.includes('旧记忆') && withEcho.includes('猫咪'))
check('无回响时不出现旧记忆段', !withoutEcho.includes('旧记忆'))

// ⑤ 两个入口都接的是共享模块（静态接线检查）
const diarySource = fs.readFileSync(new URL('../lib/diary-worker.js', import.meta.url), 'utf8')
const debriefSource = fs.readFileSync(new URL('../tools/commands/debrief.mjs', import.meta.url), 'utf8')
check('diary-worker 使用共享 memory-echo', diarySource.includes("from '../tools/lib/memory-echo.mjs'") && diarySource.includes('queryMemoryEcho(life'))
check('diary 查询带上素材正文（job.sources 没有标题字段）', diarySource.includes("String(s.text ?? '').slice(0, 120)"))
check('debrief 使用共享 memory-echo', debriefSource.includes("from '../lib/memory-echo.mjs'") && debriefSource.includes('report.memoryEcho'))

fs.rmSync(home, { recursive: true, force: true })
console.log('')
console.log(`  结果：${pass} 通过 / ${fail} 失败`)
process.exitCode = fail ? 1 : 0
