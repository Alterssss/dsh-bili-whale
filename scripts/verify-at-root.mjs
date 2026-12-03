#!/usr/bin/env node
// 验证 #94：at 收件箱的楼根来自 native_uri 的 comment_root_id，而不是 source_id。
//
//   node scripts/verify-at-root.mjs
import { rootFromNativeUri } from '../tools/lib/msgfeed.mjs'

let pass = 0, fail = 0
const check = (name, ok, detail = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${name}${detail ? '  ' + detail : ''}`)
  ok ? pass++ : fail++
}

// 现场样本（2026-12-03 实测）：楼中楼里 @ 她，root 与 source_id 不同
const nested = 'bilibili://video/117545520732031?page=0&comment_root_id=318984024049&comment_secondary_id=318984384097'
check('楼中楼 @：能取到真正的楼根', rootFromNativeUri(nested) === '318984024049', rootFromNativeUri(nested))
check('楼根 ≠ source_id（这正是 #94 的坑）', rootFromNativeUri(nested) !== '318984384097')

const topLevel = 'bilibili://video/117545520732031?page=0&comment_root_id=318984384097'
check('顶层评论 @：楼根就是那条评论', rootFromNativeUri(topLevel) === '318984384097')

check('reply 类型的 uri 不参与（返回空）', rootFromNativeUri(nested, 'reply') === '')
check('没有 uri → 空', rootFromNativeUri('') === '')
check('乱七八糟的 uri → 空', rootFromNativeUri('https://www.bilibili.com/video/BV1xx') === '')

// 模拟 pullFeed 的映射：root_id 才是权威，root_id=0 时才用 native_uri
function mappedRoot(item, kind) {
  const direct = String(item.root_id ?? '')
  if (direct && direct !== '0') return direct
  return rootFromNativeUri(item.native_uri, kind) || direct
}
check('root_id 有值时以它为准',
  mappedRoot({ root_id: 322051164640, native_uri: nested }, 'at') === '322051164640')
check('root_id=0 时回落到 native_uri',
  mappedRoot({ root_id: 0, native_uri: nested }, 'at') === '318984024049')
check('两样都没有时保持 0（交给调用方报"未知"，不再拿 parent 顶替）',
  mappedRoot({ root_id: 0, native_uri: '' }, 'at') === '0')

console.log('')
console.log(`  结果：${pass} 通过 / ${fail} 失败`)
process.exitCode = fail ? 1 : 0
