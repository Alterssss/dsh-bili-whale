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
 * 清单类私信太长就拆成多条发；正文类不拆，超过上限就截断。
 *   · 默认单条 ≤ 595 码点 —— dm.mjs 的硬上限是 600，留出余量给前缀和省略号
 *   · 清单类的一行（`1. …` 或 `BV…` 开头）算「一条视频」，每条私信最多 5 条；
 *     不是清单的普通段落不受这条约束，只按字数拆
 *   · 优先在换行处断开，保证「一条视频一行」不被劈成两半
 *   · 单行本身超长才按码点硬切（不丢字）
 * @param {string} text 原始正文（不含前缀）
 * @param {{limit?:number,maxListItems?:number}} [options]
 * @returns {string[]} 按发送顺序排好的若干段；没有内容时返回 ['']
 */
const LIST_LINE = /^\s*(?:\d+\s*[.、)]|BV[0-9A-Za-z]{10})/

/** 清单类私信的单条预算（给 dm.mjs 的 600 留 5 字余量）—— 清单靠拆分，不截断 */
export const DM_SPLIT_LIMIT = 595
/** 正文类私信（详评 / 观后感 / 收工小结）的硬上限：500 字以内（495 目标 + 省略号余量），超了就截，不拆 */
export const DM_DETAIL_LIMIT = 495
export const DM_DETAIL_PREFIX = '【详评'

/** 一段正文里有没有「清单行」（`1. …` 或 `BV…` 开头），≥2 行就算清单私信 */
export function isDmList(text) {
  return String(text ?? '').split('\n').filter(line => LIST_LINE.test(line)).length >= 2
}

/**
 * 决定这条私信怎么发。
 *   · 清单（≥2 行清单行）→ 拆分：每条 ≤595 字、最多 5 条视频
 *   · 正文（详评 / 观后感 / 收工小结）→ 硬上限 495 字（500 内），超了截断（不能超过，不是拆开）
 *   · 显式 --max-chars N → 按 N 硬截断，夹在 100–595
 * @returns {{limit:number, mode:'split'|'truncate'}}
 */
export function dmLimitFor(text, maxChars) {
  const n = Number(maxChars)
  if (Number.isFinite(n) && n >= 100) return { limit: Math.min(DM_SPLIT_LIMIT, Math.floor(n)), mode: 'truncate' }
  if (isDmList(text)) return { limit: DM_SPLIT_LIMIT, mode: 'split' }
  return { limit: DM_DETAIL_LIMIT, mode: 'truncate' }
}

export function splitDmText(text, { limit = 595, maxListItems = 5 } = {}) {
  const cap = Math.max(20, Math.min(limit, 595))
  const maxItems = Math.max(1, Number(maxListItems) || 5)
  const count = s => Array.from(s).length
  const chunks = []
  let cur = '', items = 0
  const push = () => { if (cur) { chunks.push(cur); cur = ''; items = 0 } }
  for (const line of String(text ?? '').split('\n')) {
    const isItem = LIST_LINE.test(line)
    const candidate = cur ? cur + '\n' + line : line
    const overItems = isItem && items >= maxItems
    if (!overItems && count(candidate) <= cap) { cur = candidate; if (isItem) items += 1; continue }
    push()
    if (count(line) <= cap) { cur = line; items = isItem ? 1 : 0; continue }
    let rest = Array.from(line)
    while (rest.length > cap) { chunks.push(rest.slice(0, cap).join('')); rest = rest.slice(cap) }
    cur = rest.join(''); items = isItem ? 1 : 0
  }
  push()
  return chunks.length ? chunks : ['']
}

/**
 * 把一段通知正文修成 dm.mjs 一定接受的最终消息。
 * @param {string} text 原始正文（不含前缀）
 * @param {{limit?:number,prefix?:string,suffix?:string,target?:number}} [options]
 * @returns {string} 含前缀的最终消息；短正文原样返回（不加省略号）
 */
export function fitDmText(text, { limit = 600, prefix = ' ', suffix = ELLIPSIS, target = 595 } = {}) {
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
