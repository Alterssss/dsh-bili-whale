import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createAffectWorker } from '../lib/affect-worker.js'
import { affectConfig } from '../tools/lib/affect-config.mjs'
import { DAY, HOUR, freshTopic, hash, selectable, topicKind } from '../tools/lib/affect-engine.mjs'
import { chatOpportunity, opportunityChatConfig } from '../tools/lib/chat-opportunity.mjs'
import { lifeConfig } from '../tools/lib/life-config.mjs'
import { config } from '../tools/lib/config.mjs'
import { lifeStore } from '../tools/lib/life-runtime.mjs'

function verifyFreshness() {
  const at = Date.parse('2026-12-07T12:00:00+08:00')
  const oldTopic = { createdAt: at - 25 * HOUR, sources: [{ at: at - 30 * HOUR }], expiresAt: at + DAY }
  const fresh = { createdAt: at - 23 * HOUR, sources: [{ at: at - 2 * HOUR }], expiresAt: at + DAY }
  assert.equal(freshTopic(oldTopic, at), false, '>24h 旧 topic 应被拦截')
  assert.equal(freshTopic(fresh, at), true, '≤24h topic 应放行')
  assert.equal(freshTopic({ ...fresh, sources: [{ at: at - 25 * HOUR }] }, at), false, '来源素材 >24h 应被拦截')
  console.log('PASS affect 24h freshness: >24h blocked, ≤24h allowed')
}

const args = process.argv.slice(2)
if (args[0] === '--repair' && (args.length === 1 || (args.length === 2 && args[1] === '--apply'))) {
  const full = config({ fresh: true })
  if (!full.self?.mid || !full.owner?.mid) throw Error('请先配置插件账号和主人')
  const apply = args.length === 2
  console.log(JSON.stringify({ apply, ...await lifeStore(full).repairAffectTopics({ apply }) }, null, 2))
} else if (args.length) {
  throw Error('用法：node scripts/verify-affect-topics.mjs [--repair [--apply]]')
} else {
  verifyConfigClamping()
  verifyFreshness()
  await verify()
}

async function verify() {
  const home = await mkdtemp(path.join(os.tmpdir(), 'whale-affect-'))
  let at = Date.parse('2026-11-29T04:10:00Z')
  const full = {
    self: { mid: '101' },
    owner: { mid: '202', name: 'Fixture Owner' },
    life: { autonomy: true, draftMode: 'direct', corpusEnabled: false, affect: { trigger: 50, shareDecayPerHour: 0 } },
    share: { enabled: true, via: 'comment' },
    chat: { followup: false, idle: false },
    night: { windows: [{ start: '00:00', end: '23:59', wakes: 1 }] },
  }
  const life = lifeStore(full, { dshHome: home, now: () => at, fullConfig: () => full })
  const topicEffect = (job, summary, extra = {}) => ({
    action: 'create',
    topicId: null,
    summary,
    reasonToShare: '值得和主人聊聊这个具体做法',
    category: 'new-understanding',
    confidence: 0.95,
    sourceEventIds: job.sources.map(source => source.id),
    quotes: job.sources.map(source => ({ eventId: source.id, text: source.text })),
    ...extra,
  })
  const commit = (job, topicEffects, moodEffects = []) =>
    life.commitAffectJob(job.id, job.lease, JSON.stringify({ topicEffects, moodEffects, contextHints: [] }))
  const coverage = text => JSON.stringify({ covered: true, quote: text })
  const settle = async (request, receipt) => {
    assert.equal(life.check(request).allow, true)
    const token = await life.reserve(request)
    await life.dispatch(token, async () => ({ receipt }))
    await life.settle(token, { status: 'sent', receipt })
    return token
  }
  try {
    at -= 60 * 60_000
    const ownerEvent = await life.ingestOwnerMessage({
      messageId: 'owner-turn', actor: full.owner.mid, text: '主人在聊今天的天气',
    })
    at += 60 * 60_000
    const conversation = await life.claimAffectJob()
    assert.equal(conversation.sources[0].kind, 'received')
    const conversationEffect = topicEffect(conversation, '一段日常对话')
    await commit(conversation, [conversationEffect], [{
      category: 'shared-interest', confidence: 0.95, sourceEventIds: conversationEffect.sourceEventIds,
      quotes: conversationEffect.quotes, relatedTopicId: null,
    }])
    assert.equal(life.read().affect.topics.length, 0)
    assert.ok(life.affectStatus().mood > 0)
    assert.equal(life.affectStatus().share, 0)
    console.log('PASS 对话仍可影响心情，但不创建分享话题')

    const privateVideo = 'BV0000000001'
    const publicVideo = 'BV0000000002'
    await life.record('video-read', {
      origin: 'video', target: privateVideo, text: '字幕里用光影表现了水面的深浅', data: { subtitle: true },
    })
    await life.record('video-read', {
      origin: 'video', target: publicVideo, text: '字幕里解释了如何用叠色画出晚霞', data: { subtitle: true },
    })
    at += 121_000
    const material = await life.claimAffectJob()
    assert.equal(material.sources.length, 2)
    const materialEffects = material.sources.map(source => topicEffect({ sources: [source] }, source.text,
      { confidence: 0.60 }))
    await commit(material, materialEffects, [{
      category: 'shared-interest', confidence: 0.55, sourceEventIds: materialEffects[0].sourceEventIds,
      quotes: materialEffects[0].quotes, relatedTopicId: null,
    }])
    const materialAnalysis = life.read().affect.recentChanges.at(-1)
    assert.ok(Math.abs(materialAnalysis.moodDelta - 4.4) < 1e-9)
    assert.equal(materialAnalysis.applied, 3)
    assert.equal(materialAnalysis.fallbackTopics, 0)
    const [privateTopic, publicTopic] = life.read().affect.topics
    assert.equal(topicKind(privateTopic), 'material')
    assert.ok(privateTopic.expiresAt - privateTopic.createdAt <= DAY, 'topic 默认过期窗口应 ≤24h')
    assert.equal(life.affectStatus().openTopics, 2)
    console.log('PASS 有效字幕在真机出现的 0.60 / 0.55 置信度下建题并提升心情')

    // Normal replies, including requests reserved by an older process, carry no coverage forward.
    const reply = { channel: 'dm', scene: 'private-reply', target: full.owner.mid, text: '今天的天气确实不错' }
    const oldReply = await life.reserve(reply)
    assert.equal(life.read().pending[oldReply].affectTopicRefs, undefined)
    await life.tx(s => {
      s.pending[oldReply].affectTopicRefs = [{ topicId: privateTopic.id, revision: privateTopic.revision }]
    })
    await life.dispatch(oldReply, async () => ({}))
    await life.settle(oldReply, { status: 'sent', receipt: 'mock-reply' })
    assert.equal(life.affectStatus().coveragePending, 0)
    assert.equal(life.affectStatus().openTopics, 2)
    console.log('PASS 普通私信与升级前的私信回执均不占用覆盖核对')

    // A valid public check remains available, while thirteen old private checks can be repaired.
    const commentText = '晚霞是分几层颜色叠出来的，字幕讲得很清楚'
    await settle({
      channel: 'comment', scene: 'public-comment', target: publicVideo, video: publicVideo,
      thread: '1:123:top', text: commentText, auto: true, share: true,
    }, '1234')
    const publicCheck = await life.claimAffectCoverage({ batch: true })
    assert.equal(publicCheck.topic.id, publicTopic.id)
    assert.equal(publicCheck.text, commentText)
    assert.equal(publicCheck.batchTopics, undefined)
    await life.tx(({ affect }) => {
      affect.topics.find(t => t.id === privateTopic.id).status = 'needs-reconcile'
      const legacy = affect.topics.find(t => t.id === privateTopic.id)
      legacy.reconcile = { visibility: 'private', lease: 'old-private-check' }
      for (let index = 0; index < 12; index++) {
        affect.topics.push({
          ...structuredClone(legacy), id: 'legacy-chat-' + index, credit: 12, accrualAdded: 8,
          expiresAt: index === 0 ? at - 1 : at + DAY,
          sourceEventIds: [ownerEvent.id], sources: conversation.sources,
        })
      }
      affect.share.value = 80
    })
    const before = life.checkpointStatus()
    const repair = { reopened: 1, closed: 12, openTopics: 1 }
    assert.deepEqual(life.repairAffectTopics(), repair)
    assert.deepEqual(life.checkpointStatus(), before)
    assert.deepEqual(await life.repairAffectTopics({ apply: true }), repair)
    const repaired = life.checkpointStatus()
    assert.deepEqual(await life.repairAffectTopics({ apply: true }), { reopened: 0, closed: 0, openTopics: 1 })
    assert.deepEqual(life.checkpointStatus(), repaired)
    assert.equal(life.affectStatus().coveragePending, 1)
    const saved = life.read().affect
    const oldChat = saved.topics.find(t => t.id === 'legacy-chat-1')
    assert.equal(topicKind(oldChat), 'conversation')
    assert.equal(oldChat.status, 'suppressed')
    assert.equal(oldChat.reconcile, undefined)
    assert.equal(selectable({ ...oldChat, status: 'open', creditReleased: false }, at), false)
    assert.equal(oldChat.creditReleased, true)
    assert.equal(saved.share.value, 80)
    console.log('PASS 13 条旧核对结案且分享欲保持 80，预览只读，重复执行不写入，有效公开核对保留')

    assert.equal(life.affectPreview(full).privateChat.eligible, true)
    assert.equal(life.affectPreview({ ...full, share: { ...full.share, enabled: false } }).privateChat.reason,
      'private-route-unavailable')

    // Process the initiative first: public coverage consumes the same existing accounting budget.
    const dmText = '刚看到一段用光影表现水面深浅的做法，想给你看看'
    const stages = []
    const worker = createAffectWorker({
      store: () => life, config: () => full, now: () => at,
      complete: async ({ stage }) => {
        stages.push(stage)
        if (stage === 'generate') return JSON.stringify({ action: 'send', text: dmText })
        if (stage === 'coverage-check') return coverage(dmText)
        throw Error('unexpected stage: ' + stage)
      },
      send: async ({ planId, draftId }) => {
        const plan = life.read().affect.pendingInitiative
        assert.equal(plan.topicId, privateTopic.id)
        assert.equal(plan.textHash, hash(dmText))
        const request = life.validateAffectPlanRequest(planId, draftId, dmText, full)
        await settle({ ...request, share: true, video: 'affect:' + planId }, 'mock-initiative')
        return { ok: true }
      },
    })
    assert.deepEqual(await worker.tick(), { status: 'sent' })
    assert.deepEqual(stages, ['generate', 'coverage-check'])
    assert.equal(life.read().affect.topics.find(t => t.id === privateTopic.id).status, 'expressed')
    assert.equal((await life.commitAffectCoverage(publicCheck, coverage(commentText))).covered, true)
    assert.equal(life.read().affect.topics.find(t => t.id === publicTopic.id).status, 'expressed')
    assert.equal(life.affectStatus().coveragePending, 0)
    assert.ok(life.affectStatus().share < saved.share.value)
    console.log('PASS 公开评论与主动私信在 via=comment 下均完成发送回执、核对与结算（离线模拟）')

    const fallbackVideo = await life.record('video-read', {
      origin: 'video', target: 'BV0000000003',
      text: '[P1]\n[00:04] [音乐]\n[00:07] 作者把颜色分成三层逐步叠加',
      data: { subtitle: true },
    })
    at += 121_000
    const fallbackJob = await life.claimAffectJob()
    await commit(fallbackJob, [topicEffect(fallbackJob, '置信度过低的模型提案', { confidence: 0.1 })])
    const fallbackState = life.read().affect
    const fallbackTopic = fallbackState.topics.find(t => t.sourceEventIds.includes(fallbackVideo.id))
    assert.ok(fallbackTopic && selectable(fallbackTopic, at))
    assert.equal(fallbackTopic.summary, '字幕摘录：作者把颜色分成三层逐步叠加')
    assert.equal(fallbackState.recentChanges.at(-1).fallbackTopics, 1)
    assert.equal(fallbackState.recentChanges.at(-1).outcome, 'applied')
    assert.ok(!fallbackState.topics.some(t => t.summary === '置信度过低的模型提案'))

    const title = '同一镜头的三种布光'
    const description = '影片展示了同一镜头的三种布光方式，并逐步对比每种方式带来的阴影变化与主体轮廓。'
      + '最后一段解释如何用柔光降低反差。'
    const descriptionVideo = await life.record('video-read', {
      origin: 'video', target: 'BV0000000004', text: title + '\n' + description,
      data: { title, subtitle: false },
    })
    at += 121_000
    const emptyJob = await life.claimAffectJob()
    await commit(emptyJob, [])
    const descriptionTopic = life.read().affect.topics.find(t => t.sourceEventIds.includes(descriptionVideo.id))
    assert.ok(descriptionTopic && selectable(descriptionTopic, at))
    assert.equal(descriptionTopic.summary, '作者简介摘录：' + description)
    console.log('PASS 模型提案过低或为空时，字幕及作者简介都可用逐字摘录建题')

    await life.tx(({ affect }) => {
      const topic = affect.topics.find(t => t.id === fallbackTopic.id)
      topic.status = 'needs-reconcile'
      topic.reconcile = { visibility: 'public', attempt: 2 }
    })
    const shareBeforeClose = life.read().affect.share.value
    assert.equal(await life.claimAffectCoverage(), null)
    const closed = life.read().affect.topics.find(t => t.id === fallbackTopic.id)
    assert.equal(closed.status, 'suppressed')
    assert.equal(closed.suppressionReason, 'coverage-unresolved')
    assert.equal(closed.creditReleased, true)
    assert.equal(life.read().affect.share.value, shareBeforeClose)

    await life.ingestOwnerMessage({
      messageId: 'owner-stop-topic', actor: full.owner.mid, text: '请停止讨论这个布光视频',
    })
    at += 121_000
    const suppressJob = await life.claimAffectJob()
    assert.ok(suppressJob.topics.some(t => t.id === descriptionTopic.id))
    await commit(suppressJob, [topicEffect(suppressJob, null, {
      action: 'suppress', topicId: descriptionTopic.id,
    })])
    const suppressed = life.read().affect.topics.find(t => t.id === descriptionTopic.id)
    assert.equal(suppressed.status, 'suppressed')
    assert.equal(suppressed.suppressionReason, 'owner-boundary')
    assert.equal(life.read().affect.share.value, shareBeforeClose)
    console.log('PASS 覆盖核对重试耗尽和主人要求停止均结案，不扣分享欲')
    await verifyFollowup(home)
  } finally {
    await rm(home, { recursive: true, force: true })
  }
}

function verifyConfigClamping() {
  const warnings = []
  const originalWarn = console.warn
  console.warn = message => warnings.push(message)
  try {
    const affect = lifeConfig({ affect: {
      moodHalfLifeHours: -10, shareDecayPerHour: 200, initiativeGapMinutes: 1,
      trigger: -5, rearm: 120, initiativeDailyMax: Infinity, ownerIdleMinutes: NaN,
    } }).affect
    assert.equal(affect.moodHalfLifeHours, 1)
    assert.equal(affect.shareDecayPerHour, 10)
    assert.equal(affect.initiativeGapMinutes, 60)
    assert.equal(affect.initiativeDailyMax, 5)
    assert.equal(affect.ownerIdleMinutes, 30)
    assert.equal(affect.trigger, 40)
    assert.equal(affect.rearm, 39)
    assert.equal(affectConfig({ trigger: 40, rearm: 39.5 }).rearm, 39.5)

    const chat = opportunityChatConfig({
      maxParts: 50, chance: -1, idleHours: 300, dailyMax: -3,
      dynamicChance: Infinity, dynamicDailyMax: { toString: 5 },
    })
    assert.equal(chat.maxParts, 6)
    assert.equal(chat.chance, 0)
    assert.equal(chat.idleHours, 168)
    assert.equal(chat.dailyMax, 0)
    assert.equal(chat.dynamicChance, 1)
    assert.equal(chat.dynamicDailyMax, 1)
    assert.ok(warnings.some(line => line.includes('affect.initiativeGapMinutes -> 60 (CONFIG_CLAMPED)')))
    assert.ok(warnings.some(line => line.includes('affect.rearm -> 39 (CONFIG_REARM_BELOW_TRIGGER)')))
    assert.ok(warnings.some(line => line.includes('chat.idleHours -> 168 (CONFIG_NORMALIZED)')))
    assert.ok(warnings.some(line => line.includes('chat.dynamicDailyMax -> 1 (CONFIG_DEFAULTED)')))
    const count = warnings.length
    affectConfig({ initiativeGapMinutes: 1 })
    opportunityChatConfig({ idleHours: 300 })
    assert.equal(warnings.length, count)
  } finally {
    console.warn = originalWarn
  }
  console.log('PASS affect 与 chat 数值越界自动截断，诊断限频且不抛异常')
}

async function verifyFollowup(home) {
  let at = Date.parse('2026-11-29T04:10:00Z')
  const full = {
    self: { mid: '301' },
    owner: { mid: '302', name: 'Followup Owner' },
    life: { autonomy: true, draftMode: 'direct', corpusEnabled: false, affect: { initiativeDailyMax: 2 } },
    share: { enabled: true, via: 'comment' },
    chat: { followup: true, chance: 1, dailyMax: 1 },
    night: { windows: [{ start: '00:00', end: '23:59', wakes: 1 }] },
  }
  const life = lifeStore(full, { dshHome: home, now: () => at, fullConfig: () => full })
  const lastAttempt = at - 10 * 60_000
  const lastInitiative = at - 12 * 60_000
  await life.tx(({ affect }) => {
    affect.daily.attempts = 2
    affect.lastAttemptAt = lastAttempt
    affect.share.lastInitiativeAt = lastInitiative
  })
  const makeTurn = async index => {
    await life.ingestOwnerMessage({
      messageId: 'followup-in-' + index, actor: full.owner.mid, text: '你有别的选片办法吗？' + index,
    })
    at += 1_000
    const reply = {
      channel: 'dm', scene: 'private-reply', target: full.owner.mid,
      text: '可以先看感兴趣的题材。' + index,
    }
    const token = await life.reserve(reply)
    await life.dispatch(token, async () => ({}))
    await life.settle(token, { status: 'sent', receipt: 'reply-' + index })
  }
  await makeTurn(1)
  at += 29_999
  assert.equal(chatOpportunity(life.read(), full, at), null)
  at += 1
  const opportunity = chatOpportunity(life.read(), full, at)
  assert.equal(opportunity.kind, 'followup')
  assert.equal(life.affectPreview(full).privateChat.eligible, true)
  const dmText = '还可以用视频的字幕预览，很快就能判断要不要继续。'
  const worker = createAffectWorker({
    store: () => life, config: () => full, now: () => at,
    complete: async ({ stage }) => {
      if (stage === 'analysis') return JSON.stringify({ topicEffects: [], moodEffects: [], contextHints: [] })
      if (stage === 'generate') return JSON.stringify({ action: 'send', text: dmText })
      if (stage === 'coverage-check') return JSON.stringify({ covered: true, quote: dmText })
      throw Error('unexpected stage: ' + stage)
    },
    send: async ({ planId, draftId }) => {
      const state = life.read()
      assert.equal(state.affect.pendingInitiative.opportunity.kind, 'followup')
      assert.ok(state.affect.chatAttempts.includes(opportunity.key))
      assert.equal(chatOpportunity(state, full, at), null)
      const request = life.validateAffectPlanRequest(planId, draftId, dmText, full)
      const token = await life.reserve({ ...request, share: true })
      await life.dispatch(token, async () => ({}))
      await life.settle(token, { status: 'sent', receipt: 'followup-1' })
      return { ok: true }
    },
  })
  assert.deepEqual(await worker.tick(), { status: 'sent' })
  const after = life.read().affect
  assert.equal(after.daily.attempts, 2)
  assert.equal(after.lastAttemptAt, lastAttempt)
  assert.equal(after.share.lastInitiativeAt, lastInitiative)
  assert.equal(life.affectStatus().daily.followupAttempts, 1)

  at += 60_000
  await makeTurn(2)
  at += 30_000
  assert.equal(chatOpportunity(life.read(), full, at).kind, 'followup')
  assert.equal(life.affectPreview(full).privateChat.reason, 'daily-max')
  assert.equal(await life.claimAffectInitiative(full), null)
  at += 31 * 60_000
  assert.equal(life.affectPreview(full).privateChat.reason, 'cooldown')
  assert.equal(await life.claimAffectInitiative(full), null)
  at = lastAttempt + 180 * 60_000
  assert.equal(life.affectPreview(full).privateChat.reason, 'daily-max')

  at += DAY
  await makeTurn(3)
  at += 5 * 60_000
  assert.equal(life.affectStatus().daily.followupAttempts, 0)
  assert.equal(life.affectPreview(full).privateChat.eligible, true)
  at += 1
  assert.equal(chatOpportunity(life.read(), full, at), null)
  console.log('PASS 普通主动分享冷却且日额度耗尽时补话可发送，仍受每轮一次、独立日额度与 30 秒至 5 分钟窗口限制')
}
