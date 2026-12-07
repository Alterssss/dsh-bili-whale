#!/usr/bin/env node
// v1.1.0-3H: prompt-facing memory dehydration and working-exchange dedupe.
import assert from 'node:assert/strict'
import { renderMemoryForPrompt } from '../tools/lib/memory-context.mjs'
import { workingSegments } from '../tools/lib/cognition.mjs'

const at = Date.parse('2026-12-07T12:00:00+08:00')
const stored = {
  id: 'm-understanding', version: 2, type: 'understanding', subject: 'self',
  text: '她在私信里更愿意先接住情绪，再给具体建议。',
  scope: { scenes: ['private-reply'] }, status: 'provisional', epistemic: 'inferred',
  appliesTo: '主人表达低落时', doThis: '先接情绪，再问是否需要建议',
  falsifiedBy: '主人明确表示不想被安慰', alternatives: ['只是当天累了'],
  sourceIds: ['s1', 's2'], behaviorLinks: [{ when: '低落', adjustment: '接情绪' }],
  observationWindow: { from: at - 3600000, to: at },
}
const rendered = renderMemoryForPrompt(stored, { links: stored.behaviorLinks })
assert.equal(rendered.id, stored.id)
assert.equal(rendered.version, stored.version)
assert.equal(rendered.text, stored.text)
assert.equal(rendered.alternatives, undefined)
assert.equal(rendered.falsifiedBy, undefined)
assert.equal(rendered.sourceCount, undefined)
assert.equal(rendered.appliesTo, undefined)
const legacy = renderMemoryForPrompt({ ...stored, text: '本鲸说会先接住情绪。' }, { links: [] })
assert.ok(!legacy.text.includes('本鲸'))
assert.ok(legacy.text.includes('本喵'))
console.log('PASS pattern/understanding prompt row strips audit fields but keeps id/version/text')

assert.deepEqual(stored.alternatives, ['只是当天累了'])
assert.deepEqual(stored.sourceIds, ['s1', 's2'])
assert.equal(stored.falsifiedBy, '主人明确表示不想被安慰')
console.log('PASS stored memory keeps alternatives/falsifiedBy/sourceIds')

const s = {
  cognition: {
    working: {
      outbound: [
        { id: 'o1', at: at - 1000, text: '本喵在呢', visibility: 'private', scope: { scenes: ['private-reply'] } },
        { id: 'o2', at: at - 500, text: '本喵在呢', visibility: 'private', scope: { scenes: ['private-reply'] } },
        { id: 'o3', at: at - 100, text: '刚刚去看了猫', visibility: 'private', scope: { scenes: ['private-reply'] } },
      ],
      exchanges: [
        { id: 'e1', at: at - 800, text: '本喵在呢', visibility: 'private', scope: { scenes: ['private-reply'] } },
      ],
      questions: [],
    },
  },
}
const rows = workingSegments(s, 'private-reply', at)
const texts = rows.map(r => JSON.parse(r.text))
assert.equal(rows.length, 2)
assert.equal(texts.filter(x => x.recentOutbound?.text === '本喵在呢' || x.currentExchange?.text === '本喵在呢').length, 1)
assert.ok(texts.some(x => x.recentOutbound?.text === '刚刚去看了猫'))
assert.ok(!rows.some(r => r.text.includes('phase')))
console.log('PASS recentOutbound/currentExchange duplicate text collapsed, phase wrapper removed')
