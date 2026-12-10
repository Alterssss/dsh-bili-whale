/**
 * ：深读条数的唯一取值规则。
 *
 * 以前「再挑2–3条深读」是写死在唤醒提示词里的，配置里的 deepReadMax 只有 round 管道认，
 * 结果配了全读也还是只读两三条。现在唤醒提示词和 round 管道共用这里的规则：
 *   · 没配 / 空 / 非法 → 默认 3（提示词写「2–3条」）
 *   · 数字 1–20        → 就那么多条
 *   · all / 全部 / 全读 → 全读
 * 取值顺序与 pipelineConfig 一致：显式 pipeline.deepReadMax 优先，其次旧键 bw_cfg_deepReadMax。
 */
export const DEEP_READ_DEFAULT = 3

export function normalizeDeepReadMax(raw) {
  if (raw === undefined || raw === null) return undefined
  if (typeof raw === 'number') return Number.isInteger(raw) && raw >= 1 && raw <= 20 ? raw : undefined
  const s = String(raw).trim().toLowerCase()
  if (!s) return undefined
  if (s === 'all' || s === '全部' || s === '全读') return 'all'
  if (/^\d+$/.test(s)) {
    const n = Number(s)
    return n >= 1 && n <= 20 ? n : undefined
  }
  return undefined
}

export function deepReadSetting(cfg = {}) {
  const value = normalizeDeepReadMax(cfg?.pipeline?.deepReadMax ?? cfg?.bw_cfg_deepReadMax)
  if (value === 'all') return { all: true, n: null, value: 'all', text: '候选全部深读' }
  if (typeof value === 'number') return { all: false, n: value, value, text: '再挑' + value + '条深读' }
  return { all: false, n: null, value: undefined, text: '再挑2–3条深读' }
}
