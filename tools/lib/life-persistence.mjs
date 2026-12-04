import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'

const id = () => crypto.randomUUID()

// Windows 上 rename 可能被安全软件/索引器/并发读者短暂占住（EPERM/EACCES/EBUSY）。
// 这是原子替换的固有抖动，不是数据错误：短暂退避后重试，拿到锁的那个瞬间就能完成。
const RENAME_RETRY_CODES = new Set(['EPERM', 'EACCES', 'EBUSY'])
const RENAME_ATTEMPTS = 8

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

function retryFile(operation, { retry = true } = {}) {
  let delay = 20
  for (let attempt = 0; ; attempt += 1) {
    try {
      return operation()
    } catch (error) {
      if (!retry || !RENAME_RETRY_CODES.has(error.code) || attempt >= RENAME_ATTEMPTS - 1) throw error
      sleepSync(delay)
      delay = Math.min(300, delay * 2)
    }
  }
}

export function renameWithRetry(from, to, opts) {
  return retryFile(() => fs.renameSync(from, to), opts)
}

export function readTextWithRetry(file, opts) {
  return retryFile(() => fs.readFileSync(file, 'utf8'), opts)
}

export function initialLifeState() {
  return {
    version: 1,
    revision: 0,
    events: [],
    threads: {},
    pending: {},
    memories: [],
    proposals: [],
    drafts: [],
    agenda: [],
    leases: [],
    archives: [],
    settings: {},
  }
}

export function atomicWriteJson(file, value, opts) {
  atomicWriteText(file, JSON.stringify(value) + '\n', opts)
}

export function atomicWriteText(file, text, opts) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = file + '.' + id() + '.tmp'
  try {
    const fd = fs.openSync(tmp, 'w', 0o600)
    try {
      fs.writeFileSync(fd, text)
      fs.fsyncSync(fd)
    } finally {
      fs.closeSync(fd)
    }
    renameWithRetry(tmp, file, opts)
  } finally {
    retryFile(() => fs.rmSync(tmp, { force: true }), opts)
  }
}

/**
 * Owns checkpoint authority and compatibility-projection reads.
 * Validation remains injected so this module does not own subsystem schemas.
 */
export function createLifePersistence({ account, owner, file, checkpointFile, validate, digest }) {
  function checkpoint() {
    const committed = JSON.parse(fs.readFileSync(checkpointFile, 'utf8'))
    if (
      committed.schema !== 1 ||
      committed.account !== account ||
      committed.owner !== owner ||
      committed.digest !== digest(committed.state)
    ) {
      throw Error('检查点身份、版本或校验失败')
    }
    return validate(committed.state)
  }

  function read() {
    if (!String(account).trim() || !String(owner).trim()) return initialLifeState()
    try {
      const projection = JSON.parse(fs.readFileSync(file, 'utf8'))
      validate(projection)
      if (fs.existsSync(checkpointFile)) {
        const committed = checkpoint()
        if (committed.revision < projection.revision) throw Error('投影超前于检查点')
        return committed
      }
      if (projection.settings.checkpointSchema === 1) {
        throw Error('权威检查点缺失，不能退回旧投影')
      }
      return projection
    } catch (error) {
      if (error.code === 'ENOENT') {
        if (fs.existsSync(checkpointFile)) return checkpoint()
        return initialLifeState()
      }
      throw Error('长期状态损坏，已停止相关写操作：' + file + '；' + error.message)
    }
  }

  return { checkpoint, read }
}
