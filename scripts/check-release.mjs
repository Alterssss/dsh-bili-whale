#!/usr/bin/env node
// 用法：node scripts/check-release.mjs [release.zip|已解压目录]
// 不传参数时校验当前仓库；只使用 Node 内置模块和系统解压工具，完全离线。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const repositoryRoot = fileURLToPath(new URL('../', import.meta.url))
const input = process.argv[2]
if (input === '--help' || input === '-h') {
  console.log('用法：node scripts/check-release.mjs [release.zip|已解压目录]')
  process.exit(0)
}
if (process.argv.length > 3) throw Error('参数过多；请只指定一个 release zip 或已解压目录')

const isFile = file => {
  try { return fs.statSync(file).isFile() } catch { return false }
}
const isDirectory = dir => {
  try { return fs.statSync(dir).isDirectory() } catch { return false }
}
const walk = (dir, extensionFilter = () => true) => {
  const result = []
  if (!isDirectory(dir)) return result
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name)
    if (entry.isDirectory()) result.push(...walk(file, extensionFilter))
    else if (entry.isFile() && extensionFilter(file)) result.push(file)
  }
  return result.sort()
}

function extractZip(zip, destination) {
  const quoted = value => "'" + value.replaceAll("'", "''") + "'"
  const attempts = process.platform === 'win32'
    ? [
        ['powershell', ['-NoProfile', '-NonInteractive', '-Command', 'Expand-Archive -LiteralPath ' + quoted(zip) + ' -DestinationPath ' + quoted(destination) + ' -Force']],
        ['tar', ['--force-local', '-xf', zip, '-C', destination]],
      ]
    : [
        ['unzip', ['-q', zip, '-d', destination]],
        ['tar', ['-xf', zip, '-C', destination]],
      ]
  const errors = []
  for (const [command, args] of attempts) {
    const result = spawnSync(command, args, { encoding: 'utf8', windowsHide: true })
    if (result.status === 0) return
    errors.push(command + ': ' + (result.error?.message || result.stderr || 'exit ' + result.status))
  }
  throw Error('无法解压 zip：\n' + errors.join('\n'))
}

function findPackageRoot(extracted) {
  const valid = dir => isFile(path.join(dir, 'package.json')) && isDirectory(path.join(dir, 'lib')) && isDirectory(path.join(dir, 'tools'))
  if (valid(extracted)) return extracted
  const candidates = walk(extracted, file => path.basename(file) === 'package.json')
    .map(file => path.dirname(file)).filter(valid)
  if (candidates.length === 1) return candidates[0]
  throw Error(candidates.length ? 'zip 中存在多个插件根目录，无法自动选择' : 'zip 中找不到同时包含 package.json、lib/、tools/ 的插件根目录')
}

// 仅遮蔽注释，保留字符串内容与换行，避免把示例或注释里的 import 当成依赖。
function maskComments(source) {
  const chars = [...source]
  let state = 'code'
  for (let i = 0; i < chars.length; i++) {
    const c = chars[i], next = chars[i + 1]
    if (state === 'line') {
      if (c === '\n' || c === '\r') state = 'code'
      else chars[i] = ' '
      continue
    }
    if (state === 'block') {
      if (c === '*' && next === '/') {
        chars[i] = chars[i + 1] = ' '
        i++
        state = 'code'
      } else if (c !== '\n' && c !== '\r') chars[i] = ' '
      continue
    }
    if (state === 'code') {
      if (c === '/' && next === '/') {
        chars[i] = chars[i + 1] = ' '
        i++
        state = 'line'
      } else if (c === '/' && next === '*') {
        chars[i] = chars[i + 1] = ' '
        i++
        state = 'block'
      } else if (c === "'") state = 'single'
      else if (c === '"') state = 'double'
      else if (c === '`') state = 'template'
      continue
    }
    if (c === '\\') i++
    else if ((state === 'single' && c === "'") || (state === 'double' && c === '"') || (state === 'template' && c === '`')) state = 'code'
  }
  return chars.join('')
}

function relativeImports(source) {
  const clean = maskComments(source)
  const specs = new Set()
  const patterns = [
    /\b(?:import|export)\s+(?:[^'";]*?\s+from\s*)?['"]([^'"]+)['"]/g,
    /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
    /\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
  ]
  for (const pattern of patterns) {
    for (const match of clean.matchAll(pattern)) {
      if (match[1].startsWith('./') || match[1].startsWith('../')) specs.add(match[1])
    }
  }
  return [...specs]
}

function resolveExisting(fromFile, specifier) {
  const clean = specifier.split(/[?#]/, 1)[0]
  const target = path.resolve(path.dirname(fromFile), clean)
  const candidates = [target]
  if (!path.extname(target)) {
    for (const extension of ['.js', '.mjs', '.cjs', '.json']) candidates.push(target + extension)
  }
  for (const extension of ['.js', '.mjs', '.cjs', '.json']) candidates.push(path.join(target, 'index' + extension))
  return candidates.some(isFile)
}

let temporary
try {
  let root = repositoryRoot
  if (input) {
    const target = path.resolve(input)
    if (isDirectory(target)) root = target
    else if (isFile(target) && path.extname(target).toLowerCase() === '.zip') {
      temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'whale-release-'))
      extractZip(target, temporary)
      root = findPackageRoot(temporary)
    } else throw Error('输入必须是存在的 .zip 文件或已解压目录：' + target)
  }

  const errors = []
  for (const required of ['package.json', 'lib', 'tools', 'lib/index.js', 'tools/bili.mjs']) {
    if (!fs.existsSync(path.join(root, required))) errors.push('缺少必需条目：' + required)
  }
  const files = ['lib', 'tools'].flatMap(dir => walk(path.join(root, dir), file => /\.(?:js|mjs)$/i.test(file)))
  if (!files.length) errors.push('lib/ 与 tools/ 下没有可检查的 JS/MJS 文件')

  let importCount = 0
  for (const file of files) {
    const relative = path.relative(root, file)
    const source = fs.readFileSync(file, 'utf8')
    for (const specifier of relativeImports(source)) {
      importCount++
      if (!resolveExisting(file, specifier)) errors.push(relative + '：相对依赖不存在：' + specifier)
    }
    const checked = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8', windowsHide: true, maxBuffer: 1024 * 1024 })
    if (checked.error || checked.status !== 0) {
      errors.push(relative + '：node --check 失败：' + (checked.error?.message || checked.stderr || 'exit ' + checked.status).trim())
    }
  }

  if (errors.length) {
    console.error('FAIL release check：' + errors.length + ' 个问题')
    for (const error of errors) console.error(' - ' + error)
    process.exitCode = 1
  } else {
    console.log('PASS release check')
    console.log('root=' + root)
    console.log('syntaxFiles=' + files.length + ' relativeImports=' + importCount + ' missing=0 syntaxErrors=0')
  }
} catch (error) {
  console.error('FAIL release check：' + error.message)
  process.exitCode = 1
} finally {
  if (temporary) fs.rmSync(temporary, { recursive: true, force: true })
}
