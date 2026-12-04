#!/usr/bin/env node
// 验证：preference / commitment 从主人明确表态形成记忆，并能影响选片与唤醒提示
//
//   node scripts/verify-preference-commitment.mjs
//   纯离线：临时 DSH_HOME，不触网、不读写真实配置。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { lifeStore } from '../tools/lib/life-runtime.mjs'
import { formationPrompt } from '../lib/formation-worker.js'
import { activeCommitments, createInitiativeSessionBridge, wakePrompt } from '../lib/scheduler.js'

let pass = 0, fail = 0
const check = (name, ok, detail = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${name}${detail ? '  ' + detail : ''}`)
  ok ? pass++ : fail++
}

// ① 提示词与预算的静态约定
{
  const prompt = formationPrompt({ stage: 'extract', input: { events: [], memories: [], candidates: [], relations: [] }, previousDiagnostic: null })
  check('提取提示词引导 preference', prompt.includes('preference') && prompt.includes('owner_explicit'))
  check('提取提示词引导 commitment 与完成条件', prompt.includes('commitment') && prompt.includes('完成条件'))
  const reviewPromptText = formationPrompt({ stage: 'review', input: { events: [], candidates: [], relations: [] }, previousDiagnostic: null })
  check('复核提示词要求 preference/commitment 明确标记', reviewPromptText.includes('explicitDirective=true、longTerm=true'))
  const source = fs.readFileSync(new URL('../lib/formation-worker.js', import.meta.url), 'utf8')
  check('提取预算为 16000（历史旧账不是代码遗漏）', source.includes("job.stage==='review'?20000:16000"))
}

// ② 真实归纳：主人明确表态 → preference + commitment
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'pref-commit-'))
const cfg = {
  self: { mid: '1', name: '鲸鱼' }, owner: { mid: '2', name: '主人' },
  life: { enabled: true, learningEnabled: true, affect: { enabled: false } },
  listen: { dm: false, comment: false }, diary: { enabled: false },
}
const store = lifeStore(cfg, { dshHome: home })

const prefText = '我爱看猫咪视频，以后多给我推点猫咪'
const commitText = '这周先看 DSH 相关的内容，周末之前别推带货'
const e1 = await store.ingestOwnerMessage({ text: prefText, actor: '2', messageId: 'p5b-1', channel: 'bili-dm' })
const e2 = await store.ingestOwnerMessage({ text: commitText, actor: '2', messageId: 'p5b-2', channel: 'bili-dm' })
check('两条主人消息已落事件且标为 owner', !!e1?.id && !!e2?.id && e1.verifiedRole === 'owner' && e2.verifiedRole === 'owner')

const extractJob = await store.planFormation({ force: true })
check('能建立归纳作业', !!extractJob?.jobId, 'jobId=' + String(extractJob?.jobId))
const ids = (extractJob?.input?.events ?? []).map(e => e.id)
check('作业包含两条主人来源', e1?.id && ids.includes(e1.id) && ids.includes(e2.id))

const candidates = [
  {
    key: 'p1', subject: 'owner', type: 'preference',
    text: '主人爱看猫咪视频，希望以后多推猫咪内容',
    sourceIds: [e1.id], quotes: [{ eventId: e1.id, text: '我爱看猫咪视频' }],
    scope: { scenes: ['private-reply', 'private-recommendation'], scene: 'watch', field: 'keyword', value: '猫咪' },
    visibility: 'private', epistemic: 'owner_explicit', effect: 'prefer',
  },
  {
    key: 'c1', subject: 'owner', type: 'commitment',
    text: '这周先看 DSH 相关内容，周末前不推带货；完成条件：看完至少两条 DSH 视频',
    sourceIds: [e2.id], quotes: [{ eventId: e2.id, text: '这周先看 DSH 相关的内容' }],
    scope: { scenes: ['private-reply', 'private-recommendation'] },
    visibility: 'private', epistemic: 'owner_explicit', temporalKind: 'commitment',
  },
]
const submitted = await store.submitFormation(extractJob.jobId, extractJob.token, { candidates, relations: [], summary: '主人口味与本周约定' })
check('候选通过提取层校验', submitted?.status === 'review_pending' && submitted.candidates === 2, JSON.stringify(submitted))

const reviewJob = await store.claimReview()
check('能领到复核作业', !!reviewJob?.jobId && reviewJob.stage === 'review')
const decisions = [
  { key: 'p1', action: 'accept', reason: '主人原话明确表达喜好', explicitDirective: true, longTerm: true },
  { key: 'c1', action: 'accept', reason: '主人原话明确给出本周安排', explicitDirective: true, longTerm: true },
]
const committed = await store.commitFormation(reviewJob.jobId, reviewJob.token, { decisions, relationDecisions: [] }, { isolateInvalid: true })
check('复核提交成功', !!committed, JSON.stringify(committed ?? null).slice(0, 120))

const memories = store.read().memories ?? []
const pref = memories.find(m => m.type === 'preference' && m.active)
const commit = memories.find(m => m.type === 'commitment' && m.active)
check('preference 记忆已形成', !!pref, pref ? String(pref.text).slice(0, 40) : '无')
check('preference 带 effect/scope 字段', !!pref && pref.effect === 'prefer' && pref.scope?.scene === 'watch' && pref.scope?.field === 'keyword' && pref.scope?.value === '猫咪')
check('commitment 记忆已形成', !!commit, commit ? String(commit.text).slice(0, 40) : '无')
check('commitment 带完成条件', !!commit && String(commit.text).includes('完成条件'))

// ③ preference 直接影响选片打分
const scored = store.preferences({ title: '猫咪日常：一只橘猫的午后', author: '某UP', bvid: 'BV1xx411c7XX' }, 'watch')
check('选片命中 preference（boost > 0）', scored.boost > 0, 'boost=' + scored.boost)
const negative = store.preferences({ title: '完全无关的编程教程', author: '某UP', bvid: 'BV1yy411c7YY' }, 'watch')
check('无关标题不加分', negative.boost === 0)

// ④ 唤醒提示词注入 commitment
const commitments = activeCommitments(store)
check('activeCommitments 能取到当前约定', commitments.length === 1 && commitments[0].includes('DSH'), JSON.stringify(commitments))
const wake = wakePrompt({ atText: '12-04 20:00', window: '20:00' }, '人设', 5, 'dm', 'direct', {}, {}, commitments)
check('唤醒提示词包含【主人给的计划/约定】', wake.includes('【主人给的计划/约定】') && wake.includes('DSH'))

// ⑤ 主会话接入点是占位且默认禁用
const bridge = createInitiativeSessionBridge()
check('接入点默认 disabled', bridge.enabled === false)
let bridgeCode = null
try { await bridge.request({ planId: 'x' }) } catch (e) { bridgeCode = e.code }
check('未接入时返回 INITIATIVE_BRIDGE_DISABLED', bridgeCode === 'INITIATIVE_BRIDGE_DISABLED', String(bridgeCode))

fs.rmSync(home, { recursive: true, force: true })
console.log('')
console.log(`  结果：${pass} 通过 / ${fail} 失败`)
process.exitCode = fail ? 1 : 0
