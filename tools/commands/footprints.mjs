#!/usr/bin/env node
// 足迹只读出口：footprints [--days 7] [--json|--today|--todo] [--write]
import { config } from '../lib/config.mjs'
import { lifeStore } from '../lib/life-runtime.mjs'
import { buildFootprints, formatCompact, writeFootprints } from '../../lib/footprints.js'

const argv = process.argv.slice(2)
const opt = {}
for (let i = 0; i < argv.length; i += 1) {
  const a = argv[i]
  if (a === '--days') opt.days = Number(argv[++i] ?? 7)
  else if (a === '--json') opt.json = true
  else if (a === '--today') opt.view = 'all'
  else if (a === '--todo') opt.view = 'todo'
  else if (a === '--write') opt.write = true
}
const days = Number.isFinite(opt.days) && opt.days > 0 ? Math.min(90, opt.days) : 7
const life = lifeStore(config())
if (!life?.shelf) { console.error('life.shelf 不可用'); process.exit(3) }
if (opt.write) {
  const { file } = writeFootprints(life, { days, now: Date.now() })
  console.log(JSON.stringify({ ok: true, file, days }))
} else {
  const fp = buildFootprints(life, { days, now: Date.now() })
  if (opt.json) console.log(JSON.stringify(fp, null, 2))
  else console.log(formatCompact(fp, { view: opt.view ?? 'all' }))
}
