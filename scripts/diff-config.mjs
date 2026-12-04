#!/usr/bin/env node
// 只读对比：线上配置 vs docs/production-profile.json
// 只比较基线里存在的键；不读凭据、不写任何文件、不打印配置里的非基线键。
//
// 用法：
//   node scripts/diff-config.mjs [--json]
//   环境变量 BILI_WHALE_CONFIG 可指定配置文件（默认 ~/.dsh/bili-whale.config.json）
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const baselinePath = path.join(here, '..', 'docs', 'production-profile.json')
const cfgPath = process.env.BILI_WHALE_CONFIG || path.join(os.homedir(), '.dsh', 'bili-whale.config.json')
const asJson = process.argv.includes('--json')

function load(file, label) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')) }
  catch (e) { console.error(label + ' 读取失败：' + e.code + ' ' + (e.message ?? '')); process.exit(2) }
}

const baseline = load(baselinePath, '基线')
const live = load(cfgPath, '线上配置')

function walk(want, got, base) {
  const out = []
  for (const [k, v] of Object.entries(want)) {
    if (k.startsWith('_')) continue
    const p = base ? base + '.' + k : k
    const g = got == null ? undefined : got[k]
    if (v && typeof v === 'object' && !Array.isArray(v)) out.push(...walk(v, g ?? {}, p))
    else out.push({ key: p, baseline: v, live: g === undefined ? null : g })
  }
  return out
}

const rows = walk(baseline, live, '')
const diffs = rows.filter(r => JSON.stringify(r.baseline) !== JSON.stringify(r.live))

if (asJson) {
  console.log(JSON.stringify({ config: cfgPath, baseline: baselinePath, checked: rows.length, differences: diffs }, null, 2))
} else {
  console.log('配置对比（只读）：' + cfgPath)
  console.log('基线：' + baselinePath)
  console.log('检查键 ' + rows.length + ' 个，差异 ' + diffs.length + ' 个')
  if (!diffs.length) console.log('✓ 与正式基线一致')
  for (const d of diffs) console.log('  ' + d.key + '：线上 ' + JSON.stringify(d.live) + ' → 基线 ' + JSON.stringify(d.baseline))
}
process.exit(0)
