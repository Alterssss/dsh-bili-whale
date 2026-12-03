import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'whale-dsh-compat-'))
Object.assign(process.env, {
  HOME: home, USERPROFILE: home, DSH_HOME: home,
  BILI_WHALE_CONFIG: path.join(home, 'config.json'),
  BILI_WHALE_PERSONA: path.join(home, 'persona.md'),
})
const routes = new Map()
const cleanups = []
const warnings = []
const warn = console.warn
let connection = { isTrusted: () => true }

async function settings(host, peer, headers = {}) {
  const req = { method: 'GET', headers: { host, ...headers }, socket: { remoteAddress: peer } }
  const res = {
    writeHead(code) { this.statusCode = code },
    end(data) { this.body = data && JSON.parse(data) },
  }
  await routes.get('/dsh-bili/api/settings')(req, res)
  return res
}

try {
  const { default: plugin } = await import('../lib/index.js')
  console.warn = (...args) => warnings.push(args.join(' '))
  plugin.apply({
    get: name => name === 'connection' ? connection : undefined,
    webServer: { register({ path, handler }) { routes.set(path, handler); return () => routes.delete(path) } },
    effect(register) { cleanups.push(register()) },
  })

  for (const [host, peer] of [
    ['127.0.0.1:8756', '127.0.0.1'], ['localhost:8756', '::ffff:127.0.0.1'], ['[::1]:8756', '::1'],
  ]) {
    const res = await settings(host, peer, { origin: 'http://' + host })
    assert.equal(res.statusCode, 200)
    assert.equal(res.body.ok, true)
  }
  assert.equal((await settings('localhost', '::1')).statusCode, 200)
  assert.equal(warnings.filter(line => line.includes('DSH_LOOPBACK_FALLBACK')).length, 1)
  console.log('PASS compatible loopback routes and throttled diagnostic')

  for (const [host, peer, headers] of [
    ['whale.lan', '192.0.2.1'], ['whale.lan', '127.0.0.1'], ['localhost', '192.0.2.1'],
    ['localhost', undefined], ['localhost', '::1', { origin: 'https://example.org' }],
    ['localhost', '::1', { 'sec-fetch-site': 'cross-site' }],
  ]) assert.equal((await settings(host, peer, headers)).statusCode, 403)
  connection = null
  assert.equal((await settings('localhost', '::1')).statusCode, 503)
  console.log('PASS nonlocal requests rejected and missing service stays unavailable')

  let verdict
  let calls = 0
  connection = {
    isTrusted: req => req.headers.host === 'whale.lan',
    requestRejection() { calls++; return verdict },
  }
  for (verdict of [undefined, null, false]) assert.equal((await settings('whale.lan', '192.0.2.1')).statusCode, 200)
  for (verdict of [401, 403, true]) assert.equal((await settings('localhost', '::1')).statusCode, verdict === true ? 403 : verdict)
  assert.equal((await settings('unknown.lan', '192.0.2.1')).statusCode, 403)
  assert.equal(calls, 6)
  connection.requestRejection = () => { throw Error('unavailable') }
  assert.equal((await settings('localhost', '::1')).statusCode, 503)
  console.log('PASS legacy trust, authorization, and failure handling')
} finally {
  console.warn = warn
  for (const cleanup of cleanups.reverse()) cleanup()
  fs.rmSync(home, { recursive: true, force: true })
}
