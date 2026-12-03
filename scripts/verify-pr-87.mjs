#!/usr/bin/env node
// 用法：node scripts/verify-pr-87.mjs [已合入 #87 的仓库根目录]
// 完全离线：只读取候选代码与临时 behavior 章节，不投递会话、不访问网络。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

if (process.argv.includes('--help') || process.argv.includes('-h')) {
  console.log('用法：node scripts/verify-pr-87.mjs [已合入 #87 的仓库根目录]')
  process.exit(0)
}
if (process.argv.length > 3) throw Error('参数过多；请只指定一个仓库根目录')
const repositoryRoot = path.resolve(process.argv[2] ?? fileURLToPath(new URL('../', import.meta.url)))
const required = ['tools/lib/behavior.mjs', 'tools/lib/expression.mjs', 'lib/session-delivery.js']
const missing = required.filter(file => !fs.existsSync(path.join(repositoryRoot, file)))
if (missing.length) throw Error('缺少验收文件：' + missing.join('、'))
const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'whale-pr87-'))

try {
  const raw = '<!-- 文件维护说明 -->\n# 本地定制标题\n\n第一段保留。\n<!--\n多行注释\n第二行\n-->\n\n## 本地定制章节\n保留 # 井号与正文。\n'
  fs.writeFileSync(path.join(temporary, 'common.md'), raw)
  const module = await import(pathToFileURL(path.join(repositoryRoot, 'tools', 'lib', 'behavior.mjs')).href)
  assert.equal(typeof module.loadBehavior, 'function')
  const load = options => module.loadBehavior(['common'], { root: temporary, ...options })[0].text

  assert.equal(load(), raw, '默认读取必须逐字保留原文')
  console.log('PASS #87 默认 loadBehavior / behavior read 原文不变')

  const titleOnly = '# 本地定制标题\n\n正文与 <!-- 注释 --> 保留。\n'
  fs.writeFileSync(path.join(temporary, 'common.md'), titleOnly)
  assert.equal(load({ stripTitle: true }), '正文与 <!-- 注释 --> 保留。')
  console.log('PASS #87 可单独剥离首个 H1，不误删 HTML 注释')

  fs.writeFileSync(path.join(temporary, 'common.md'), raw)
  const commentsOnly = load({ stripComments: true })
  assert.match(commentsOnly, /^# 本地定制标题/)
  assert.doesNotMatch(commentsOnly, /文件维护说明|多行注释|第二行/)
  assert.match(commentsOnly, /第一段保留/)
  console.log('PASS #87 可单独剥离单行与多行 HTML 注释，保留标题')

  const tidy = load({ stripTitle: true, stripComments: true })
  assert.doesNotMatch(tidy, /本地定制标题|文件维护说明|多行注释|第二行/)
  assert.match(tidy, /第一段保留/)
  assert.match(tidy, /## 本地定制章节/)
  assert.match(tidy, /保留 # 井号与正文。/)
  console.log('PASS #87 提示词模式同时清理标题与注释，保留本地定制章节及正文井号')

  const delivery = fs.readFileSync(path.join(repositoryRoot, 'lib', 'session-delivery.js'), 'utf8')
  const expression = fs.readFileSync(path.join(repositoryRoot, 'tools', 'lib', 'expression.mjs'), 'utf8')
  assert.match(delivery, /loadBehavior\([\s\S]*?stripTitle:\s*true,\s*stripComments:\s*true/)
  assert.match(expression, /loadBehavior\(\['public-comment'\],\s*\{\s*stripTitle:\s*true,\s*stripComments:\s*true\s*\}\)/)
  console.log('PASS #87 session-delivery 与 public-comment 表达入口均显式启用清理')
  console.log('PR #87 PASS: 5 groups; filesystem fixtures only; network forbidden')
} finally {
  fs.rmSync(temporary, { recursive: true, force: true })
}
