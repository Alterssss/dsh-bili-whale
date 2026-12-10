import { createRequire } from 'node:module'

// jieba 是可选依赖（package.json optionalDependencies）——
//   装失败不阻断 npm install；这里同步加载，失败静默降级为整句模式（行为不比现状差）。
//   用 createRequire 而不是 import()：保持 preferenceKeywords 是同步函数，feed.mjs 调用点零改动。
const nodeRequire = createRequire(import.meta.url)
let jieba = null
try {
  const { Jieba } = nodeRequire('@node-rs/jieba')
  const dictModule = nodeRequire('@node-rs/jieba/dict.js')
  const dict = dictModule.dict ?? dictModule.default?.dict
  jieba = Jieba.withDict(dict)
} catch {}

// 分词开关：feed.mjs 用它决定是否提示「jieba 未安装，兴趣走整句搜索」
export const segmenterStatus = () => (jieba ? 'jieba' : 'fallback')

const genericWords = new Set(['工具', '插件', '教程', '视频', '内容', '分享', '推荐'])
const normalize = value => String(value ?? '').normalize('NFKC').trim().toLowerCase()

export function preferenceSearch(value) {
  return String(value ?? '').normalize('NFKC').trim().replace(/\s+/g, ' ').slice(0, 100)
}

export function preferenceMatches(title, preference) {
  const text = normalize(title)
  const parts = [...new Set(normalize(preference).split(/[\s·,，、/]+|与|和|及/).filter(Boolean))]
  if (!parts.length) return false
  const contains = term => {
    if (!/^[a-z0-9_]+$/.test(term)) return text.includes(term)
    return new RegExp('(?:^|[^a-z0-9_])' + term + '(?:$|[^a-z0-9_])').test(text)
  }
  const specific = parts.filter(part => !genericWords.has(part))
  const generic = parts.filter(part => genericWords.has(part))
  return specific.every(contains) && (!generic.length || generic.some(contains))
}

// 兴趣 → 检索词的唯一入口。
//   jieba 实现已就位（装不上时降级整句，行为不比现状差）。
//   jieba 之上只加三层薄规则（都不是"分词"）：
//     ① 分隔符预切：与/和/及/以及/顿号先断句——jieba 会把连接词吐成独立 token，预切同时防止组合词跨连接词拼接；
//     ② 相邻 2+2 组合词：jieba 把「本地网络」切成「本地」+「网络」，单搜「本地」是噪声——贪婪从左成对拼回，
//        不滑窗（滑窗会造出「变化城市」这类跨词垃圾）；
//     ③ 泛词/纯数字过滤 + 每轮随机抽 n 个（n=MAX_KEYWORDS，当前 2；不按固定顺序取，
//        "原序前 n"会饿死后面的词——和旧 slice(0,6) 饿死第 7 条兴趣同病。每轮 feed 洗一次，跨轮自然轮换）。
//   全泛词/纯数字 → 整句兜底；以后换分词器/调规则只动这一个函数。
const SEPARATOR = /[\s·,，、/|]+|以及|与|和|及/
const genericTokens = new Set(['工具', '插件', '教程', '视频', '内容', '分享', '推荐', '学习', '开发', '相关', '合集', '发展'])
// 每兴趣每轮抽取的检索词数 n（当前 2；调大前先想预算：兴趣数×n×6 时间档 vs 搜索预算 24）
const MAX_KEYWORDS = 2
const isPairable = token => /^[\u4e00-\u9fff]{2}$/.test(token)

export function preferenceKeywords(preference) {
  const text = String(preference ?? '').normalize('NFKC').trim()
  if (!text) return []
  if (!jieba) return [text]
  const candidates = []
  for (const clause of text.split(SEPARATOR).filter(Boolean)) {
    const parts = jieba.cut(clause, true).filter(token => token.trim() && /[\u4e00-\u9fffA-Za-z0-9]/.test(token))
    for (let i = 0; i < parts.length;) {
      const a = parts[i]
      const b = parts[i + 1]
      if (b && isPairable(a) && isPairable(b)) { candidates.push(a + b); i += 2 }
      else { candidates.push(a); i += 1 }
    }
  }
  const unique = [...new Map(candidates.map(token => [token.toLowerCase(), token])).values()]
  const specific = unique.filter(token => !genericTokens.has(token) && !/^\d+$/.test(token))
  if (!specific.length) return [text]
  // 随机抽 n 个——固定"长度优先+原序前 n"会让排在后面的词永远搜不到
  const shuffled = [...specific]
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]]
  }
  const chosen = shuffled.slice(0, MAX_KEYWORDS)
  return chosen.sort((a, b) => specific.indexOf(a) - specific.indexOf(b))   // 输出按原序，trace 好读
}

// 兴趣 → { id, preference, keywords } 组。
//   preference 是归一化后的兴趣名（配额/轮转/诊断的身份）；keywords 是要执行的检索词。
//   keywordsOverride 仅测试用：key 必须是 preferenceSearch 处理后的兴趣名，不接配置、不进 PR 功能面。
//   每兴趣最多 2 个检索词：预算数学是 兴趣数×2 词×6 时间档（当前 5 兴趣=60 次计划）vs 搜索预算 24，第 3 个词永远轮不到。
export function buildPreferenceGroups(preferences, keywordsOverride = {}) {
  return preferences.map((preference, index) => {
    const normalized = preferenceSearch(preference)
    const supplied = keywordsOverride[normalized]
    const raw = Array.isArray(supplied) && supplied.length ? supplied : preferenceKeywords(normalized)
    const keywords = [...new Set(raw.map(preferenceSearch).filter(Boolean))].slice(0, 2)
    return { id: `interest-${index}`, preference: normalized, keywords }
  })
}
