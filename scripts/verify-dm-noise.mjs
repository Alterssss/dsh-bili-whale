#!/usr/bin/env node
// 验证：v1.0.6 私信去噪开关、日记短引子、fitDmText 双上限/无重复/无孤立省略号
//   node scripts/verify-dm-noise.mjs
import fs from 'node:fs'
import { fitDmText, notifyEnabled } from '../tools/lib/dm-text.mjs'
import { diaryPushIntro, createDiaryWorker } from '../lib/diary-worker.js'

let pass = 0, fail = 0
const check = (name, ok, detail = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${name}${detail ? '  ' + detail : ''}`)
  ok ? pass++ : fail++
}
const cp = s => Array.from(s).length
const lone = s => /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(s)

// ① 开关默认
{
  check('开关缺省 = false', notifyEnabled({}, 'commentReceipt') === false)
  check('开关显式 false = false', notifyEnabled({ notify: { commentReceipt: false } }, 'commentReceipt') === false)
  check('开关显式 true = true', notifyEnabled({ notify: { commentReceipt: true } }, 'commentReceipt') === true)
}

// ② fitDmText
{
  check('短正文原样保留', fitDmText('你好') === ' 你好')
  const long = fitDmText('猫'.repeat(600), { limit: 500, target: 495 })
  check('600 字 ≤495 码点', cp(long) <= 495, String(cp(long)))
  check('600 字 ≤500 单元', long.length <= 500)
  check('600 字以 … 收尾', long.endsWith('…'))
  check('600 字无孤立代理对', !lone(long))

  const tiny = fitDmText('a'.repeat(500), { limit: 40, target: 30 })
  check('小预算 ≤30 码点', cp(tiny) <= 30, String(cp(tiny)))
  check('prefix 只计一次（不以两个空格开头）', tiny.startsWith(' ') && !tiny.startsWith('  '), JSON.stringify(tiny.slice(0, 4)))

  const body = '句子。'.repeat(140) + '\n\n' + '尾巴'.repeat(50)
  const out = fitDmText(body, { limit: 500, target: 495 })
  check('省略号前没有换行', !out.includes('\n…'), JSON.stringify(out.slice(-8)))
  check('收尾无空白再接 …', !/\s…$/.test(out))
  check('换行正文仍 ≤495 码点', cp(out) <= 495)
}

// ③ 日记短引子
{
  const text = '第一句喵。第二句也喵。第三句不应该出现。'
  const intro = diaryPushIntro(text)
  const body = intro.replace(/…（全文在日记里）$/, '')
  check('短引子以「…（全文在日记里）」收尾', intro.endsWith('…（全文在日记里）'))
  check('短引子正文 ≤120 码点', cp(body) <= 120, String(cp(body)))
  check('短引子最多两句', body.includes('第一句喵。') && body.includes('第二句也喵。') && !body.includes('第三句'))
  const long = diaryPushIntro('长'.repeat(300))
  check('超长引子正文 ≤120 码点', cp(long.replace(/…（全文在日记里）$/, '')) <= 120)
  check('emoji 引子无孤立代理对', !lone(diaryPushIntro('😀'.repeat(100))))
}

// ③.5 日记开关实际行为（默认静默 / 开启恢复）
{
  const makeLife = () => {
    const events = [{ id: 'e1', kind: 'diary', text: '第一句喵。第二句喵。第三句不该出现。', at: 1 }]
    return {
      read: () => ({ events, settings: { paused: false } }),
      contextSnapshot: () => ({ segments: [] }),
      renderDiary: async () => ({ status: 'rendered' }),
      claimDiaryJob: async () => ({ id: 'j1', scope: 'public', sources: [] }),
      commitDiaryJob: async () => ({ status: 'committed', eventId: 'e1' }),
      prepareDiaryPush: async () => true,
      finishDiaryPush: async (id, status, extra) => { globalThis.__diaryFinish = { id, status, extra } },
      status: () => ({ lastPush: null }),
      rearmDiaryPush: async () => false,
    }
  }
  const complete = async () => ({ action: 'write', text: 'x', quotes: [] })
  complete.available = () => true
  const run = async enabled => {
    let calls = 0, intro = null
    const worker = createDiaryWorker({
      store: makeLife,
      config: () => ({ self: { mid: 1 }, owner: { mid: 2 }, life: { enabled: true }, diary: { enabled: true }, notify: { diaryPush: enabled } }),
      complete,
      push: async (id, signal, opts) => { calls += 1; intro = opts?.intro ?? null; return { ok: true, code: 0 } },
      persona: () => '人设',
    })
    await worker.tick()
    return { calls, intro }
  }
  const off = await run(false)
  check('diaryPush 默认关：不推送', off.calls === 0)
  const on = await run(true)
  check('diaryPush 开启：推送一次', on.calls === 1)
  check('开启时只推短引子', typeof on.intro === 'string' && on.intro.endsWith('…（全文在日记里）') && cp(on.intro.replace(/…（全文在日记里）$/, '')) <= 120, JSON.stringify(on.intro))
}

// ④ 接线
{
  const src = f => fs.readFileSync(new URL(f, import.meta.url), 'utf8')
  check('comment 使用 commentReceipt 开关', src('../tools/commands/comment.mjs').includes("notifyEnabled(config(), 'commentReceipt')"))
  check('scheduler 使用 roundReport 开关', src('../lib/scheduler.js').includes("notifyEnabled(cfg, 'roundReport')"))
  check('diary 使用 diaryPush 开关', src('../lib/diary-worker.js').includes("notifyEnabled(f,'diaryPush')"))
  check('diary 推送短引子', src('../lib/diary-worker.js').includes('diaryPushIntro(eventText)'))
}

console.log('')
console.log(`  结果：${pass} 通过 / ${fail} 失败`)
process.exitCode = fail ? 1 : 0
