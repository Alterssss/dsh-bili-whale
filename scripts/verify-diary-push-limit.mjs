#!/usr/bin/env node
// 验证：日记/DM 推送正文在 500 上限前按码点收口，不劈 emoji，短正文不误截断
//   node scripts/verify-diary-push-limit.mjs
import { fitDmText } from '../tools/lib/dm-text.mjs'

let pass = 0, fail = 0
const check = (name, ok, detail = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${name}${detail ? '  ' + detail : ''}`)
  ok ? pass++ : fail++
}
const cp = s => Array.from(s).length
const loneSurrogate = s => /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(s)
const acceptedByDm = s => cp(s) <= 500 && s.length <= 500
const longBody = '猫'.repeat(600)

// ① 317 字日记：截到 ≤295 码点、带省略号、仍被 dm 接受
{
  const out = fitDmText(longBody, { limit: 500, target: 495 })
  check('600 字截断后 ≤495 码点', cp(out) <= 495, `实际 ${cp(out)}`)
  check('截断后仍 ≤500 UTF-16', out.length <= 500, `实际 ${out.length}`)
  check('截断后以 … 收口', out.endsWith('…'))
  check('保留前导空格', out.startsWith(' '))
  check('600 字不再超过 dm 接受线', acceptedByDm(out))
  check('无孤立代理对', !loneSurrogate(out))
}

// ② emoji 密集：不能劈代理对，且 UTF-16 长度也 ≤300
{
  const out = fitDmText('😀'.repeat(260), { limit: 500, target: 495 })
  check('emoji 正文 ≤495 码点', cp(out) <= 495, `实际 ${cp(out)}`)
  check('emoji 正文 UTF-16 ≤500', out.length <= 500, `实际 ${out.length}`)
  check('emoji 正文无孤立代理对', !loneSurrogate(out))
  check('emoji 正文以 … 收口', out.endsWith('…'))
  check('emoji 正文可被 dm 接受', acceptedByDm(out))
}

// ③ 短正文原样返回，不误加省略号
{
  for (const text of ['你好喵', 'x'.repeat(100), '猫'.repeat(298)]) {
    const out = fitDmText(text, { limit: 500, target: 495 })
    check(`短正文不截断（${cp(text)} 码点）`, out === ' ' + text && !out.endsWith('…'))
  }
}

// ④ 优先在句末收口
{
  const body = '猫'.repeat(480) + '。' + '尾'.repeat(100)
  const out = fitDmText(body, { limit: 500, target: 495 })
  check('句末优先收口（。…）', out.endsWith('。…'), JSON.stringify(out.slice(-6)))
  check('句末截断仍 ≤495 码点', cp(out) <= 495)
  check('句末截断无孤立代理对', !loneSurrogate(out))
}

// ⑤ 前置空格与纯 ASCII 超长
{
  const out = fitDmText('a'.repeat(500), { limit: 500, target: 495 })
  check('ASCII 超长截断 ≤495', cp(out) <= 495 && out.length <= 500)
  check('ASCII 截断以 … 收口', out.endsWith('…'))
}

// ⑥ 接线检查（防止 helper 写了但发送路径没用上）
{
  const fs = await import('node:fs')
  const notify = fs.readFileSync(new URL('../tools/commands/notify.mjs', import.meta.url), 'utf8')
  const index = fs.readFileSync(new URL('../lib/index.js', import.meta.url), 'utf8')
  const batch = fs.readFileSync(new URL('../tools/commands/dm-batch.mjs', import.meta.url), 'utf8')
  const summary = fs.readFileSync(new URL('../tools/lib/round-summary.mjs', import.meta.url), 'utf8')
  const social = fs.readFileSync(new URL('../lib/social-worker.js', import.meta.url), 'utf8')
  check('notify 的 dm 分支经 dmLimitFor 与 fitDmText', notify.includes('dmLimitFor(') && notify.includes('fitDmText('))
  check('index 配置保存走 atomicWriteJson', index.includes('atomicWriteJson(CFG_FILE, next)'))
  check('index execNode 有 16MB maxBuffer', index.includes('maxBuffer: 16 * 1024 * 1024'))
  check('dm-batch 有 16MB maxBuffer', batch.includes('maxBuffer:16*1024*1024'))
  check('round-summary 用 Array.from 截断', summary.includes('Array.from(text)'))
  check('social-worker 用 Array.from 截断', social.includes('Array.from(String(q.said'))
}

console.log('')
console.log(`  结果：${pass} 通过 / ${fail} 失败`)
process.exitCode = fail ? 1 : 0
