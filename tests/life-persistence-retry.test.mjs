import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { atomicWriteJson } from '../tools/lib/life-persistence.mjs'

function tempFile(name = 'state.json') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'persist-retry-'))
  return { dir, file: path.join(dir, name) }
}

function withRename(impl) {
  const original = fs.renameSync
  let calls = 0
  fs.renameSync = (...args) => { calls += 1; return impl(original, ...args) }
  return { calls: () => calls, restore: () => { fs.renameSync = original } }
}

test('rename 遇到短暂 EPERM 会重试并最终写入', () => {
  const { dir, file } = tempFile()
  let fails = 2
  const patch = withRename((original, from, to) => {
    if (fails-- > 0) { const e = new Error('EPERM'); e.code = 'EPERM'; throw e }
    return original(from, to)
  })
  try {
    atomicWriteJson(file, { ok: true, n: 1 })
  } finally { patch.restore() }
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { ok: true, n: 1 })
  assert.equal(patch.calls(), 3)
  assert.equal(fs.readdirSync(dir).filter(n => n.endsWith('.tmp')).length, 0)
  fs.rmSync(dir, { recursive: true, force: true })
})

test('持续的 EPERM 重试到上限后抛错，且不留下 tmp', () => {
  const { dir, file } = tempFile()
  const patch = withRename(() => { const e = new Error('EPERM'); e.code = 'EPERM'; throw e })
  try {
    assert.throws(() => atomicWriteJson(file, { ok: false }), /EPERM/)
  } finally { patch.restore() }
  assert.equal(patch.calls(), 8)
  assert.equal(fs.readdirSync(dir).filter(n => n.endsWith('.tmp')).length, 0)
  fs.rmSync(dir, { recursive: true, force: true })
})

test('非瞬态错误（ENOSPC）不重试', () => {
  const { dir, file } = tempFile()
  const patch = withRename(() => { const e = new Error('ENOSPC'); e.code = 'ENOSPC'; throw e })
  try {
    assert.throws(() => atomicWriteJson(file, { ok: false }), /ENOSPC/)
  } finally { patch.restore() }
  assert.equal(patch.calls(), 1)
  fs.rmSync(dir, { recursive: true, force: true })
})
