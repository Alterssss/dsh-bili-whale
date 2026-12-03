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
  '    window.__clientTest = { FIELDS, Row, PendingEditor, setPath };\n' + exportNeedle)
let definition
const requests = []
const window = { __ModuleLoader__: { load: value => { definition = value } } }
const fetch = async (url, options = {}) => {
  requests.push({ url, options })
  if (url === '/dsh-bili/api/pending') {
    return { ok: true, json: async () => ({ ok: true, items: [{ id: 'draft-1', who: '离线主人', message: '待审回复', at: '2026-12-03T00:00:00.000Z' }] }) }
  }
  if (url === '/dsh-bili/api/pending/approve') return { ok: true, json: async () => ({ ok: true, rpid: 456 }) }
  if (url === '/dsh-bili/api/pending/reject') return { ok: true, json: async () => ({ ok: true }) }
  throw Error('NETWORK_FORBIDDEN: ' + url)
}
vm.runInNewContext(instrumented, {
  window, document: { baseURI: 'https://offline.invalid/' }, URL, fetch, console,
  setInterval: () => 1, clearInterval: () => {}, setTimeout, clearTimeout,
}, { filename: file })
assert.ok(definition?.factory)
definition.factory(name => { assert.equal(name, 'react'); return React })
const { FIELDS, Row, PendingEditor, setPath } = window.__clientTest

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

console.log(`CLIENT UI PASS: ${checks} groups; network forbidden; no real config or credentials read`)
