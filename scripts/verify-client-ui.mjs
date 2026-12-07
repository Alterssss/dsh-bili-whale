#!/usr/bin/env node
// 完全离线：用最小 React hook / DOM 树夹具执行 client.js 的关键 UI 行为。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const file = path.join(root, 'lib', 'client.js')
const source = fs.readFileSync(file, 'utf8')
let checks = 0
const pass = message => { checks++; console.log(`PASS ${message}`) }

assert.ok(source.includes('section("待审核回复", h(PendingEditor))'), 'PendingEditor 未挂载到设置页')
assert.ok(source.includes('cfg.life?.publicComment === false && cfg.share?.via === "comment"'), '缺少 comment 分享与禁止公开评论的联动条件')
assert.match(source, /公开评论分享也会被一并禁止/)
pass('PendingEditor 设置页挂载与公开评论联动提示')

let active = null
const h = (type, props, ...children) => ({
  type,
  props: { ...(props ?? {}), children: children.flat(Infinity).filter(x => x !== null && x !== undefined && x !== false && x !== true) },
})
const sameDeps = (a, b) => Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((x, i) => Object.is(x, b[i]))
const React = {
  createElement: h,
  useState(initial) {
    const slot = active.slot('state', () => ({ value: typeof initial === 'function' ? initial() : initial }))
    return [slot.value, value => { slot.value = typeof value === 'function' ? value(slot.value) : value }]
  },
  useRef(initial) { return active.slot('ref', () => ({ current: initial })) },
  useCallback(fn, deps) {
    const slot = active.slot('callback', () => ({ fn, deps }))
    if (!sameDeps(slot.deps, deps)) Object.assign(slot, { fn, deps })
    return slot.fn
  },
  useEffect(fn, deps) {
    const slot = active.slot('effect', () => ({ fn, deps, ran: false, cleanup: null }))
    if (!sameDeps(slot.deps, deps)) Object.assign(slot, { fn, deps, ran: false })
  },
}

function renderer(Component, props) {
  const instance = {
    hooks: [], cursor: 0, tree: null,
    slot(type, init) {
      const i = instance.cursor++
      if (!instance.hooks[i]) instance.hooks[i] = { type, ...init() }
      assert.equal(instance.hooks[i].type, type)
      return instance.hooks[i]
    },
    render() {
      instance.cursor = 0
      active = instance
      try { instance.tree = Component(props) } finally { active = null }
      return instance.tree
    },
    async runEffects() {
      for (const hook of instance.hooks) {
        if (hook?.type !== 'effect' || hook.ran) continue
        hook.ran = true
        hook.cleanup = hook.fn()
      }
      await new Promise(resolve => setImmediate(resolve))
    },
  }
  return instance
}

function findAll(node, predicate, out = []) {
  if (Array.isArray(node)) { for (const child of node) findAll(child, predicate, out); return out }
  if (!node || typeof node !== 'object') return out
  if (predicate(node)) out.push(node)
  findAll(node.props?.children, predicate, out)
  return out
}
function text(node) {
  if (Array.isArray(node)) return node.map(text).join('')
  if (node === null || node === undefined || typeof node === 'boolean') return ''
  return typeof node === 'object' ? text(node.props?.children) : String(node)
}

const exportNeedle = '    exports.apply = apply;'
assert.ok(source.includes(exportNeedle), 'client.js 导出形状已变化，无法注入离线测试入口')
const instrumented = source.replace(exportNeedle,
  '    window.__clientTest = { FIELDS, Row, LifePanel, PendingEditor, BiliWhaleSection, setPath };\n' + exportNeedle)
let definition
const requests = []
const settingsPosts = []
let settingsConfig = {}
const window = { __ModuleLoader__: { load: value => { definition = value } } }
const lifeState = () => ({
  paused: false, events: 30, archives: 1, pending: [], proposals: [], memories: [], threads: [],
  formationWorker: { status: 'idle', stage: 'extract' },
})
let learningReply = () => ({ ok: true, result: { worker: { status: 'idle', stage: 'extract' } } })
let freshReply = async () => { throw Error('UNEXPECTED_FRESH_NOW') }
const fetch = async (url, options = {}) => {
  requests.push({ url, options })
  if (url === '/dsh-bili/api/settings') {
    if (options.method === 'POST') {
      const body = JSON.parse(options.body)
      settingsPosts.push(body)
      return { ok: true, json: async () => ({ ok: true, config: body.config, configPath: '/offline/virtual-config.json' }) }
    }
    return { ok: true, json: async () => ({ ok: true, config: settingsConfig }) }
  }
  if (url === '/dsh-bili/api/persona') return { ok: true, json: async () => ({ ok: true, text: '', bytes: 0 }) }
  if (url === '/dsh-bili/api/pending') {
    return { ok: true, json: async () => ({ ok: true, items: [{ id: 'draft-1', who: '离线主人', message: '待审回复', at: '2026-12-03T00:00:00.000Z' }] }) }
  }
  if (url === '/dsh-bili/api/pending/approve') return { ok: true, json: async () => ({ ok: true, rpid: 456 }) }
  if (url === '/dsh-bili/api/pending/reject') return { ok: true, json: async () => ({ ok: true }) }
  if (url === '/dsh-bili/api/life') {
    const action = options.body ? JSON.parse(options.body).action : null
    if (action === 'learning-status') return { ok: true, json: async () => learningReply() }
    return { ok: true, json: async () => ({ ok: true, state: lifeState() }) }
  }
  if (url === '/dsh-bili/api/learning/fresh-now') return freshReply(url, options)
  throw Error('NETWORK_FORBIDDEN: ' + url)
}
const document = {
  baseURI: 'https://offline.invalid/',
  getElementById: () => null,
  createElement: tag => ({ tag }),
  head: { appendChild() {} },
}
vm.runInNewContext(instrumented, {
  window, document, URL, fetch, console,
  setInterval: () => 1, clearInterval: () => {}, setTimeout, clearTimeout,
}, { filename: file })
assert.ok(definition?.factory)
definition.factory(name => { assert.equal(name, 'react'); return React })
const { FIELDS, Row, LifePanel, PendingEditor, BiliWhaleSection, setPath } = window.__clientTest

const pending = renderer(PendingEditor, {})
pending.render()
await pending.runEffects()
pending.render()
const buttons = findAll(pending.tree, node => node.type === 'button')
const approve = buttons.find(node => text(node) === '发')
const reject = buttons.find(node => text(node) === '删')
assert.ok(approve && reject, '待审草稿未渲染发送 / 删除按钮')
await approve.props.onClick()
await reject.props.onClick()
const posts = requests.filter(x => x.options.method === 'POST')
assert.deepEqual(posts.map(x => x.url), ['/dsh-bili/api/pending/approve', '/dsh-bili/api/pending/reject'])
assert.deepEqual(posts.map(x => JSON.parse(x.options.body)), [{ id: 'draft-1' }, { id: 'draft-1' }])
assert.ok(posts.every(x => x.options.headers.accept === 'application/json'))
pass('PendingEditor 发送 / 删除按钮对接 approve / reject，并携带草稿 id')

const field = FIELDS.find(f => f.label === '禁止公开评论')
assert.ok(field)
assert.deepEqual(Array.from(field.path), ['life', 'publicComment'])
assert.equal(field.defaultValue, true)
assert.equal(field.invert, true)
function publicCommentRow(cfg) {
  const writes = []
  const view = renderer(Row, { f: field, cfg, set: (path, value) => writes.push({ path, value }) })
  view.render()
  const boxes = findAll(view.tree, node => node.type === 'input' && node.props['aria-label'] === '禁止公开评论')
  assert.equal(boxes.length, 1)
  return { box: boxes[0], writes }
}
const plain = value => JSON.parse(JSON.stringify(value))

assert.ok(!FIELDS.some(f => f.path.join('.') === 'diary.push'), '字段清单仍绑定 diary.push')
assert.ok(!source.includes('推送新写的公开日记'))
assert.ok(!source.includes('发送公开日记原文'))
assert.ok(!source.includes('group("日记与推送")'), '空日记推送分组仍被挂载')
settingsConfig = {
  diary: { enabled: true, push: true, legacyMode: 'keep' },
  notify: { type: 'dm', diaryPush: false, futureOptions: { retry: 2 } },
  night: { windows: [{ wakes: 2 }], maxWakesPerDay: 2 },
  life: { autonomy: true },
  legacyTopLevel: { keep: ['yes', 42] },
}
const settingsView = renderer(BiliWhaleSection, {})
settingsView.render()
await settingsView.runEffects()
settingsView.render()
const settingRows = findAll(settingsView.tree, node => node.type === Row)
assert.ok(settingRows.length > 0)
assert.ok(settingRows.every(node => node.props.f.path.join('.') !== 'diary.push'), '设置页仍渲染 diary.push 行')
const saveSettings = findAll(settingsView.tree, node => node.type === 'button' && text(node) === '保存')[0]
assert.ok(saveSettings, '未找到保存按钮')
await saveSettings.props.onClick()
settingsView.render()
assert.equal(settingsPosts.length, 1)
assert.deepEqual(plain(settingsPosts[0].config), plain(settingsConfig), '保存旧配置时删除或改写了既有字段')
assert.ok(text(settingsView.tree).includes('✓ 已保存'))
assert.ok(!text(settingsView.tree).includes('保存失败'))
pass('日记推送开关、旧文案与空分组移除；旧 diary.push 及未知字段原样保存')

let row = publicCommentRow({})
assert.equal(row.box.props.checked, false, '缺省 life.publicComment=true 时必须不勾选')
row.box.props.onChange({ target: { checked: true } })
assert.deepEqual(plain(row.writes), [{ path: ['life', 'publicComment'], value: false }])
row = publicCommentRow({ life: { publicComment: false } })
assert.equal(row.box.props.checked, true)
row.box.props.onChange({ target: { checked: false } })
assert.deepEqual(plain(row.writes), [{ path: ['life', 'publicComment'], value: true }])
row = publicCommentRow({ life: { publicComment: true } })
assert.equal(row.box.props.checked, false)
const saved = { share: { via: 'comment' } }
setPath(saved, field.path, false)
assert.equal(JSON.parse(JSON.stringify({ config: saved })).config.life.publicComment, false)
pass('禁止公开评论：默认 true、勾选写 false、取消勾选写 true、保存体保留字段')

const regular = FIELDS.find(f => f.label === '允许自主发公开动态')
const regularWrites = []
const regularView = renderer(Row, { f: regular, cfg: {}, set: (path, value) => regularWrites.push({ path, value }) })
regularView.render()
const regularBox = findAll(regularView.tree, node => node.type === 'input' && node.props['aria-label'] === regular.label)[0]
assert.equal(regularBox.props.checked, false)
regularBox.props.onChange({ target: { checked: true } })
assert.deepEqual(plain(regularWrites), [{ path: ['chat', 'dynamic'], value: true }])
pass('普通开关仍保持正向读写，不受反向开关影响')

const followups = FIELDS.filter(f => f.path.join('.') === 'chat.followup')
assert.equal(followups.length, 1, 'chat.followup 开关数量不是 1')
assert.equal(FIELDS.filter(f => f.label.includes('补话')).length, 1, '设置页出现重复补话开关')
const followup = followups[0]
assert.equal(followup.label, '聊完后补话')
assert.equal(followup.kind, 'switch')
assert.equal(followup.defaultValue, undefined, '聊天补话默认行为被改动')
for (const expected of ['10–25 分钟', '当前私信上下文', '有话头', '没话头安静结束', '每日上限', '23:00–09:00', '夜间静默']) {
  assert.ok(followup.hint.includes(expected), `新版补话说明缺少：${expected}`)
}
assert.ok(!source.includes('回复后几分钟内可再发一条私信'))
assert.ok(!/30\s*秒\s*[–—-]\s*5\s*分钟/.test(source), '仍残留旧后台补话时间措辞')
const followupWrites = []
const followupView = renderer(Row, { f: followup, cfg: {}, set: (path, value) => followupWrites.push({ path, value }) })
followupView.render()
const followupBox = findAll(followupView.tree, node => node.type === 'input' && node.props['aria-label'] === followup.label)[0]
assert.equal(followupBox.props.checked, false)
followupBox.props.onChange({ target: { checked: true } })
assert.deepEqual(plain(followupWrites), [{ path: ['chat', 'followup'], value: true }])
pass('聊天补话唯一开关、原键与默认行为不变，新版热会话说明无旧措辞')

async function renderLifePanel() {
  const view = renderer(LifePanel, {})
  view.render()
  await view.runEffects()
  view.render()
  return view
}
const freshnessSummary = view => findAll(view.tree, node => node.props?.['data-testid'] === 'learning-freshness')[0]
const freshnessButton = view => findAll(view.tree, node => node.type === 'button' && ['立即保鲜', '保鲜中…', '归纳运行中'].includes(text(node)))[0]
const freshRequests = () => requests.filter(x => x.url === '/dsh-bili/api/learning/fresh-now')

learningReply = () => ({ ok: true, result: {
  freshness: {
    latestOwnerConsumed: false,
    newestUnprocessedAgeMs: 5 * 60_000,
    unconsumedPrimary: 7,
    unconsumedSent: 21,
    oldestUnprocessedAgeMs: 2 * 60 * 60_000,
    todayCommitted: 3,
    todayDailyLimit: 10,
    todayAttempts: 5,
    lastSuccessAt: '2026-12-04T12:00:00.000Z',
    lastFailureCode: 'FORMATION_TIMEOUT',
    nextRetryAt: '2026-12-04T12:05:00.000Z',
  },
  archivedUnprocessed: 4,
  worker: { status: 'idle', stage: 'extract' },
} })
const fullLife = await renderLifePanel()
const fullSummary = text(freshnessSummary(fullLife))
for (const expected of [
  '最近主人消息 未归纳', '最新未处理 5 分钟', '主事件 7', 'sent 背景 21',
  '最老 2 小时 0 分', '冷存储 4', '成功 3 / 10', '尝试 5', '运行：extract',
  '最近失败码 FORMATION_TIMEOUT', '2026',
]) assert.ok(fullSummary.includes(expected), `新鲜度摘要缺少：${expected}`)
assert.ok(text(fullLife.tree).includes('冷存储整理，不等于完成归纳'))
assert.ok(freshnessButton(fullLife))
assert.equal(freshnessButton(fullLife).props.disabled, false)
pass('记忆新鲜度完整摘要、归档口径提示与 idle 按钮状态')

learningReply = () => ({ ok: true, result: { archivedUnprocessed: 2, worker: { status: 'idle' } } })
const fallbackLife = await renderLifePanel()
const fallbackSummary = text(freshnessSummary(fallbackLife))
for (const expected of [
  '最近主人消息 —', '最新未处理 —', '主事件 —', 'sent 背景 —', '最老 —',
  '冷存储 2', '成功 — / —', '尝试 —', '最近失败码 —', '下次重试 —',
]) assert.ok(fallbackSummary.includes(expected), `freshness 降级缺少：${expected}`)
pass('缺失 freshness 字段时全部新增指标优雅降级')

learningReply = () => ({ ok: true, result: { worker: { status: 'idle', stage: 'extract' } } })
let releaseFresh
freshReply = () => new Promise(resolve => {
  releaseFresh = () => resolve({ ok: true, json: async () => ({ ok: true, result: {
    message: '已优先处理最近对话', freshness: { todayCommitted: 4 }, worker: { status: 'idle' },
  } }) })
})
const lockedLife = await renderLifePanel()
const freshBefore = freshRequests().length
const firstFresh = freshnessButton(lockedLife).props.onClick()
await freshnessButton(lockedLife).props.onClick()
assert.equal(freshRequests().length, freshBefore + 1, '请求锁未拦住同 tick 重复点击')
lockedLife.render()
assert.equal(freshnessButton(lockedLife).props.disabled, true)
assert.equal(text(freshnessButton(lockedLife)), '保鲜中…')
releaseFresh()
await firstFresh
lockedLife.render()
assert.ok(text(freshnessSummary(lockedLife)).includes('已优先处理最近对话'))
assert.equal(freshnessButton(lockedLife).props.disabled, false)
const freshPost = freshRequests().at(-1)
assert.equal(freshPost.options.method, 'POST')
assert.equal(freshPost.options.body, '{}')
assert.equal(freshPost.options.headers.accept, 'application/json')
pass('立即保鲜 POST、请求中禁用、防重入与成功提示')

learningReply = () => ({ ok: true, result: { worker: { status: 'idle' } } })
freshReply = async () => ({ ok: false, json: async () => ({ ok: false, code: 'FORMATION_BUSY', error: '归纳 worker 正忙' }) })
const failedLife = await renderLifePanel()
await freshnessButton(failedLife).props.onClick()
failedLife.render()
const failure = findAll(failedLife.tree, node => node.props?.role === 'alert').map(text).join('\n')
assert.match(failure, /FORMATION_BUSY/)
assert.match(failure, /归纳 worker 正忙/)
assert.equal(freshnessButton(failedLife).props.disabled, false)
pass('立即保鲜失败码展示与失败后按钮恢复')

learningReply = () => ({ ok: true, result: { worker: { status: 'running', stage: 'review' } } })
const runningBefore = freshRequests().length
const runningLife = await renderLifePanel()
assert.equal(freshnessButton(runningLife).props.disabled, true)
assert.equal(text(freshnessButton(runningLife)), '归纳运行中')
assert.ok(text(freshnessSummary(runningLife)).includes('运行：review'))
await freshnessButton(runningLife).props.onClick()
assert.equal(freshRequests().length, runningBefore)
pass('worker 运行中禁用立即保鲜且不会发送请求')

console.log(`CLIENT UI PASS: ${checks} groups; network forbidden; no real config or credentials read`)
