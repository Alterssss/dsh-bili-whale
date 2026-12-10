import test from 'node:test'
import assert from 'node:assert/strict'
import { pipelineConfig, PIPELINE_DEFAULTS } from '../tools/local/pipeline-config.mjs'
import { deepReadSetting, normalizeDeepReadMax } from '../tools/lib/deep-read.mjs'

// 设置页取消「全读」又不填条数时，客户端发的是空的 pipeline —— 必须回到默认，而不是保留旧值。
test('空的 pipeline 回到默认深读条数', () => {
  const p = pipelineConfig({ pipeline: {} })
  assert.equal(p.deepReadMax, PIPELINE_DEFAULTS.deepReadMax)
  assert.equal(deepReadSetting({ pipeline: {} }).text, '再挑2–3条深读')
})

test('填了数字就按数字读', () => {
  assert.equal(pipelineConfig({ pipeline: { deepReadMax: 2 } }).deepReadMax, 2)
  assert.equal(deepReadSetting({ pipeline: { deepReadMax: 2 } }).text, '再挑2条深读')
})

test('all / 全部 / 全读 都归一成全读', () => {
  for (const v of ['all', '全部', '全读']) {
    assert.equal(pipelineConfig({ pipeline: { deepReadMax: v } }).deepReadMax, 'all')
    assert.equal(deepReadSetting({ pipeline: { deepReadMax: v } }).all, true)
  }
})

test('超出范围的值会被拦下来，不会静默变成全读', () => {
  assert.throws(() => pipelineConfig({ pipeline: { deepReadMax: 201 } }), /1–200 或 all/)
  assert.equal(normalizeDeepReadMax(0), undefined)
  assert.equal(normalizeDeepReadMax(200), 200)
  assert.equal(normalizeDeepReadMax(201), undefined)
  assert.equal(normalizeDeepReadMax('abc'), undefined)
})
