#!/usr/bin/env node
// 完全离线：直接执行 FootprintsPanel，验证三层结构、安全渲染与降级交互。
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

assert.ok(source.includes('section("她的足迹 / 窗台", h(FootprintsPanel))'), 'FootprintsPanel 未挂载')
assert.ok(!source.includes('dangerouslySetInnerHTML'), '设置页不得使用 HTML 注入')
assert.ok(source.includes('@media(max-width:560px)'), '缺少手机端单列布局')
assert.ok(!/FootprintsPanel[\s\S]*?setInterval\(/.test(source.split('function NotifyEditor')[0]), '足迹面板不得轮询')
pass('独立面板挂载、纯文本渲染、手机布局与无轮询约束')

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
    const slot = active.slot('effect', () => ({ fn, deps, ran: false }))
    if (!sameDeps(slot.deps, deps)) Object.assign(slot, { fn, deps, ran: false })
  },
}
function renderer(Component) {
  const instance = {
    hooks: [], cursor: 0, tree: null,
    slot(type, init) {
      const i = instance.cursor++
      if (!instance.hooks[i]) instance.hooks[i] = { type, ...init() }
      assert.equal(instance.hooks[i].type, type)
      return instance.hooks[i]
    },
    render() {
      instance.cursor = 0; active = instance
      try { instance.tree = Component({}) } finally { active = null }
      return instance.tree
    },
    async runEffects() {
      for (const hook of instance.hooks) {
        if (hook?.type !== 'effect' || hook.ran) continue
        hook.ran = true; hook.fn()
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
const clone = value => JSON.parse(JSON.stringify(value))
const children = node => node?.props?.children ?? []

const now = Date.parse('2026-12-05T04:00:00.000Z')
const todayAt = Date.parse('2026-12-05T01:00:00.000Z')
const yesterdayAt = Date.parse('2026-12-04T01:00:00.000Z')
let clockNow = now
class OfflineDate extends Date { static now() { return clockNow } }
const localRefreshLabel = () => `最近刷新 ${new Date(clockNow).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })}`
const assetId = '0123456789abcdef'
const bv = 'BV1xx411c7XX'
const full = {
  ok: true, generatedAt: now, range: { day: '2026-12-05', days: 7 },
  shelf: {
    frames: [{
      itemId: 'frame-1', assetId, thumbUrl: `/dsh-bili/api/frames/${assetId}`, bv, p: 2, timeSec: 12.5,
      why: '这格窗影最好看', path: 'C:\\secret\\frame.png', credentials: { SESSDATA: 'credential-secret' },
    }, {
      itemId: 'frame-missing', assetId: '../../evil', thumbUrl: 'file:///etc/passwd', why: '缺图也要有占位',
    }],
    appointments: [{ itemId: 'appointment-1', dueAt: now + 3600000, note: '明天再接着看', target: bv }],
    pockets: [{ itemId: 'pocket-1', phrase: '<img src=x onerror=alert(1)>', why: '觉得这句很妙', expiresAt: now + 6 * 3600000 }],
    haunts: [{ itemId: 'haunt-1', note: '街角旧书店', target: '/home/secret/haunt' }],
  },
  videos: [{
    at: todayAt - 5 * 3600000, title: '凌晨看过的片子', eventId: 'event-dawn',
  }, {
    at: todayAt, bv, title: '<img src=x onerror=alert(2)> 今天的片子', url: `https://www.bilibili.com/video/${bv}`,
    eventId: 'event-video-secret', visibility: 'private', path: '/home/secret/video.json',
  }, {
    at: yesterdayAt, title: '昨天划走的片子', status: 'skipped', url: 'file:///etc/passwd', eventId: 'event-yesterday',
  }],
  comments: [{
    at: todayAt + 60000, text: '<script>alert(3)</script> 一条原评', url: 'javascript:alert(4)',
    receipt: 'rpid-secret', SESSDATA: 'credential-secret', eventId: 'event-comment', visibility: 'public',
  }],
  diaries: [{ at: todayAt + 120000, scope: 'private', text: '今天留了一页', eventId: 'event-diary', itemId: 'diary-item' }],
  echoes: [
    { at: todayAt + 180000, text: '广告一条', ad: true, rpid: 'ad-rpid' },
    { at: todayAt + 240000, text: '已经静默的回复', silenced: true, rpid: 'quiet-rpid' },
  ],
  counts: { videos: 999, comments: 999 },
}
const empty = { ok: true, generatedAt: now, range: { day: '2026-12-05' }, shelf: { frames: [], appointments: [], pockets: [], haunts: [] }, videos: [], comments: [], diaries: [] }
let mode = 'full'
const requests = []
const fetch = async (url, options = {}) => {
  requests.push({ url, options })
  assert.equal(url, '/dsh-bili/api/footprints?days=7')
  if (mode === 'throw') throw Error('C:\\secret\\offline failure credential-secret')
  if (mode === 'http-error') return { ok: false, json: async () => ({ ok: false, error: '/home/secret credential-secret' }) }
  const payload = clone(mode === 'empty' ? empty : full)
  if (mode === 'bad-date') payload.range.day = 'not-a-day'
  return { ok: true, json: async () => payload }
}

const exportNeedle = '    exports.apply = apply;'
assert.ok(source.includes(exportNeedle), 'client.js 导出形状变化，无法注入离线测试入口')
const instrumented = source.replace(exportNeedle, '    window.__footprintsTest = { FootprintsPanel };\n' + exportNeedle)
let definition
const window = { __ModuleLoader__: { load: value => { definition = value } } }
vm.runInNewContext(instrumented, {
  window, document: { baseURI: 'https://offline.invalid/' }, URL, Date: OfflineDate, fetch, console,
  setTimeout, clearTimeout, setInterval: () => { throw Error('POLLING_FORBIDDEN') }, clearInterval: () => {},
}, { filename: file })
assert.ok(definition?.factory)
definition.factory(name => { assert.equal(name, 'react'); return React })
const { FootprintsPanel } = window.__footprintsTest

async function renderPanel() {
  const view = renderer(FootprintsPanel)
  view.render(); await view.runEffects(); view.render()
  return view
}

const fullView = await renderPanel()
const refreshTime = view => findAll(view.tree, node => node.props?.['data-testid'] === 'footprints-refresh-time')[0]
assert.equal(requests.length, 1)
assert.equal(requests[0].options.headers.accept, 'application/json')
assert.ok(findAll(fullView.tree, node => node.props?.['data-testid'] === 'footprints-panel').length === 1)
assert.equal(findAll(fullView.tree, node => node.props?.['data-shelf-kind']).length, 5)
for (const expected of ['窗台', '今天与昨天', '这格窗影最好看', '明天再接着看', '还新鲜约 6 小时', '街角旧书店', '今天', '昨天', '看了一部片', '划走了一部片', '留下了一条评论', '写了一页私人日记']) {
  assert.ok(text(fullView.tree).includes(expected), `完整面板缺少：${expected}`)
}
assert.ok(findAll(fullView.tree, node => node.type === 'section' && node.props['aria-label'] === '窗台').length === 1)
assert.ok(findAll(fullView.tree, node => node.type === 'section' && node.props['aria-label'] === '今天与昨天').length === 1)
assert.ok(refreshTime(fullView), '首次加载成功后未显示最近刷新时间')
assert.equal(text(refreshTime(fullView)), localRefreshLabel())
pass('完整窗台、四类物件、今天 / 昨天分组、生活化足迹流与首次刷新时间')

const days = findAll(fullView.tree, node => node.props?.className === 'blw-footprint-day')
assert.equal(days.length, 2)
assert.equal(text(children(days[0])[0]), '今天')
assert.equal(text(children(days[1])[0]), '昨天')
const todayEntries = findAll(days[0], node => node.props?.className === 'blw-footprint-entry').map(text)
assert.equal(todayEntries.length, 4)
assert.ok(todayEntries[0].includes('今天留了一页'), '最新日记没有位于今天顶部')
assert.ok(todayEntries[1].includes('一条原评'), '较新的评论顺序错误')
assert.ok(todayEntries[2].includes('今天的片子'), '较早的视频顺序错误')
assert.ok(todayEntries[3].includes('凌晨看过的片子'), '凌晨记录没有沉到当天底部')
pass('日期保持倒序，同一天内日记 / 评论 / 视频按最新在前排列')

const images = findAll(fullView.tree, node => node.type === 'img')
assert.equal(images.length, 1)
assert.equal(images[0].props.src, `/dsh-bili/api/frames/${assetId}`)
assert.equal(images[0].props.loading, 'lazy')
assert.equal(images[0].props.width, 120)
assert.equal(images[0].props.height, 68)
assert.ok(findAll(fullView.tree, node => node.props?.className === 'blw-frame-placeholder').length >= 1)
images[0].props.onError()
fullView.render()
assert.equal(findAll(fullView.tree, node => node.type === 'img' && node.props.src === `/dsh-bili/api/frames/${assetId}`).length, 0)
assert.ok(text(fullView.tree).includes('这张帧暂时不在相册里'))
pass('受控 thumbUrl、120×68 懒加载与缺图优雅占位')

const allText = text(fullView.tree)
for (const forbidden of ['C:\\secret', '/home/secret', 'credential-secret', 'SESSDATA', '999']) {
  assert.ok(!allText.includes(forbidden), `面板暴露了不应展示的字段：${forbidden}`)
}
for (const literal of ['<img src=x onerror=alert(1)>', '<img src=x onerror=alert(2)>', '<script>alert(3)</script>']) {
  assert.ok(allText.includes(literal), '恶意标记没有按字面文本保留')
}
assert.equal(findAll(fullView.tree, node => node.type === 'script').length, 0)
assert.equal(findAll(fullView.tree, node => node.type === 'img' && node.props.src === 'x').length, 0)
const hrefs = findAll(fullView.tree, node => node.type === 'a').map(node => node.props.href)
assert.ok(hrefs.includes(`https://www.bilibili.com/video/${bv}`))
assert.ok(hrefs.every(href => href.startsWith('http://') || href.startsWith('https://') || href.startsWith('/dsh-bili/api/frames/')))
assert.ok(hrefs.every(href => !/javascript:|file:|credential-secret|\/\/[^\s/]+@/.test(href)))
assert.ok(findAll(fullView.tree, node => node.type === 'a' && /^https?:/.test(node.props.href)).every(node => String(node.props.rel).includes('noopener') && String(node.props.rel).includes('noreferrer')))
pass('绝对路径、凭据与 KPI 不泄露，HTML 与非安全链接被拦截')

const audits = findAll(fullView.tree, node => node.props?.className === 'blw-footprint-audit')
assert.ok(audits.length >= 4)
assert.ok(audits.every(node => node.props.open === false))
assert.ok(!text(fullView.tree).includes('event-video-secret'))
const videoEntry = findAll(fullView.tree, node => node.props?.className === 'blw-footprint-entry').find(node => text(node).includes('今天的片子'))
const videoAudit = findAll(videoEntry, node => node.props?.className === 'blw-footprint-audit')[0]
const firstSummary = children(videoAudit).find(node => node.type === 'summary')
firstSummary.props.onClick({ preventDefault() {} })
fullView.render()
const opened = findAll(fullView.tree, node => node.props?.className === 'blw-footprint-audit' && node.props.open)[0]
assert.ok(opened)
assert.ok(text(opened).includes('eventId=event-video-secret'))
assert.ok(text(opened).includes('bv=' + bv))
assert.ok(!text(opened).includes('{"'))
const quiet = findAll(fullView.tree, node => node.props?.className === 'blw-quiet-replies')[0]
assert.ok(quiet && quiet.props.open === false)
assert.ok(text(children(quiet)[0]).includes('广告与已静默回复（2）'))
pass('审计默认折叠、点击展开白名单字段，广告与静默回复默认折叠')

mode = 'empty'
const emptyView = await renderPanel()
assert.ok(text(emptyView.tree).includes('窗台现在空空的'))
assert.ok(text(emptyView.tree).includes('这几天还没有留下足迹'))
assert.equal(findAll(emptyView.tree, node => node.props?.role === 'alert').length, 0)
pass('空窗台与无足迹状态自然降级')

mode = 'throw'
const failedView = await renderPanel()
assert.ok(text(failedView.tree).includes('足迹暂时读不到，请稍后再试。'))
assert.ok(!text(failedView.tree).includes('credential-secret'))
assert.equal(findAll(failedView.tree, node => node.props?.role === 'alert').length, 1)
mode = 'http-error'
const httpFailedView = await renderPanel()
assert.ok(text(httpFailedView.tree).includes('足迹暂时读不到，请稍后再试。'))
assert.ok(!text(httpFailedView.tree).includes('/home/secret'))
pass('网络与 HTTP 错误均安全降级且不反射敏感错误详情')

mode = 'bad-date'
const badDateView = await renderPanel()
assert.ok(text(badDateView.tree).includes('今天与昨天'))
assert.ok(text(badDateView.tree).includes('这格窗影最好看'))
assert.equal(findAll(badDateView.tree, node => node.props?.role === 'alert').length, 0)
pass('损坏日期字段不会导致面板崩溃')

mode = 'full'
const refreshView = await renderPanel()
const beforeRefresh = requests.length
const beforeRefreshLabel = text(refreshTime(refreshView))
const refresh = findAll(refreshView.tree, node => node.type === 'button' && text(node) === '刷新足迹')[0]
assert.ok(refresh)
clockNow = now + 47 * 60000
await refresh.props.onClick()
refreshView.render()
assert.equal(requests.length, beforeRefresh + 1)
assert.match(text(refreshTime(refreshView)), /^最近刷新 \d{2}:\d{2}$/)
assert.equal(text(refreshTime(refreshView)), localRefreshLabel())
assert.notEqual(text(refreshTime(refreshView)), beforeRefreshLabel, '手动刷新成功后时间提示没有更新')
await new Promise(resolve => setTimeout(resolve, 20))
assert.equal(requests.length, beforeRefresh + 1, '等待后发生了额外界面轮询')
assert.ok(requests.every(request => request.url === '/dsh-bili/api/footprints?days=7'))
pass('手动刷新更新本地 24 小时制时间提示，只请求固定只读端点且不轮询')

console.log(`FOOTPRINTS UI PASS: ${checks} groups; network forbidden; no real files, paths or credentials read`)
