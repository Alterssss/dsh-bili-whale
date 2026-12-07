// B站私信正文的最终长度整形：
//   · 按 Unicode 码点计算（Array.from），不劈断 emoji 代理对
//   · dm.mjs 当前用 String.length（UTF-16 单元）判 >300，所以两个上限都要满足：
//       码点 ≤ 300，UTF-16 长度 ≤ 300
//   · 超长时优先在句末/换行/空白处收口，再退化为硬截断，并补一个 …
//   · 前缀（默认一个前导空格，notify 的历史格式）只计一次，且计入最终长度
//   · 拼接省略号前先 trimEnd，避免出现「空行 + 孤立 …」
const SENTENCE_ENDS = new Set(['。', '！', '？', '!', '?', '；', ';', '…', '\n'])
const ELLIPSIS = '…'

/** 通知细分开关：只有显式 true 才推送；默认 false（静默）。 */
export function notifyEnabled(cfg, key) {
  return cfg?.notify?.[key] === true
}

/** 同时按码点与 UTF-16 单元判断是否可安全交给 dm.mjs */
function fits(text, limit) {
  return Array.from(text).length <= limit && text.length <= limit
}

/**
 * 把一段通知正文修成 dm.mjs 一定接受的最终消息。
 * @param {string} text 原始正文（不含前缀）
 * @param {{limit?:number,prefix?:string,suffix?:string,target?:number}} [options]
 * @returns {string} 含前缀的最终消息；短正文原样返回（不加省略号）
 */
export function fitDmText(text, { limit = 300, prefix = ' ', suffix = ELLIPSIS, target = 295 } = {}) {
  const body = String(text ?? '')
  const full = prefix + body
  if (fits(full, limit)) return full

  const total = Math.min(limit, target) // 截断后的总码点预算（含省略号）
  const accepted = candidate => Array.from(prefix + candidate + suffix).length <= total &&
    (prefix + candidate + suffix).length <= limit
  const bodyPoints = Array.from(body)
  let keep = bodyPoints.length
  while (keep > 0 && !accepted(bodyPoints.slice(0, keep).join(''))) keep -= 1

  // 在最后 80 个码点内找句末/换行，收口更自然
  let cut = keep
  for (let i = keep; i > Math.max(1, keep - 80); i -= 1) {
    if (SENTENCE_ENDS.has(bodyPoints[i - 1])) { cut = i; break }
  }
  // 没有句末就退到最近的空白（不把空格留在末尾）
  if (cut === keep) {
    for (let i = keep; i > Math.max(1, keep - 30); i -= 1) {
      if (/\s/u.test(bodyPoints[i - 1])) { cut = i - 1; break }
    }
  }
  cut = Math.max(1, Math.min(cut, keep))

  const build = upTo => prefix + bodyPoints.slice(0, upTo).join('').replace(/\s+$/u, '') + suffix
  let out = build(cut)
  while (!accepted(bodyPoints.slice(0, cut).join('').replace(/\s+$/u, '')) && cut > 0) {
    cut -= 1
    out = build(cut)
  }
  return out
}
