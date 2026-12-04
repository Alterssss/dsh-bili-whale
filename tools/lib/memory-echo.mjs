// v1.0.5：记忆回响的只读查询（日记 / 深读共用）
//
// 只走 memory-context 的既有编译入口：按 query 取当前场景可见的记忆段，
// 只返回 recall 段里的 1–limit 条，不做事件写入、不改变任何状态。
export function queryMemoryEcho(store, query, scene = 'private-reply', limit = 3) {
  try {
    const q = String(query ?? '').replace(/\s+/g, ' ').trim().slice(0, 200)
    if (!q) return []
    const snapshot = store.contextSnapshot(q, scene)
    if (!snapshot || snapshot.blocked) return []
    const out = []
    for (const segment of snapshot.segments ?? []) {
      if (segment.kind !== 'recall') continue
      try {
        const m = JSON.parse(segment.text)
        if (m && m.text) out.push({ type: m.type ?? 'memory', text: String(m.text).slice(0, 200) })
      } catch {}
      if (out.length >= limit) break
    }
    return out
  } catch { return [] }
}
