import { HOME } from './paths.mjs'
import { LIFE_DEFAULTS } from './life-config.mjs'
import {CHAT_DEFAULTS} from './chat-config.mjs'
// 统一配置层 —— 一个文件承载所有"属于使用者"的东西。
//
// 为什么要有它（2026-10-14 外部评审指出的最大架构缺口）：
//   在此之前，"个人化的东西"散在四处、形态还不一样 ——
//     ① `~/.bili-ai/quota.json`（额度/白名单，独立文件）
//     ② `~/.dsh/whale-night.config.json`（作息，独立文件）
//     ③ `whale-diary.md` 的叙事段落（偏好被 feed.mjs 解析 Markdown 提取 ✗ 脆弱）
//     ④ 代码里硬编码（历史昵称 SELF_NAMES ✗）
//   使用者的体验是"我得读源码才知道要改哪" ✗ —— 这不是模板，是作者的自用件。
//   现在：**填一个 `bili-whale.config.json` 就完成自定义** ✓，其余全是中性默认值。
//
// 查找顺序：$BILI_WHALE_CONFIG → ~/.dsh/bili-whale.config.json → 内置默认值（中性）
import fs from 'node:fs'
import path from 'node:path'
// ⚠️ 2026-10-21：configPath 必须 **import 进来** 才可用 ✗
//   `export { configPath } from './paths.mjs'` 只是再导出，不会创建本地绑定 →
//   下面 config() 里的 fs.readFileSync(configPath) 会拿到 undefined → 抛错 → 被 catch 吞掉
//   → 静默退回默认值（self / owner / quota / preferences 全部失效）✗ 实测踩到
import { dshPath, configPath } from './paths.mjs'

export { configPath } from './paths.mjs'

// 监听默认值只此一份：插件、CLI、调度器都从这里取（第 8 项）
export const LISTEN_DEFAULTS = Object.freeze({ onlyOwner: false, comment: false, commentIntervalSec: 60, scope: 'both', oncePerPerson: true, allDay: false, dm: true, dmIntervalSec: 60 });

/** 中性默认值：不含任何作者的个人信息，换个人也能跑。 */
export const DEFAULTS = {
  chat: CHAT_DEFAULTS,
  life: LIFE_DEFAULTS,
  sessionRotateDays: 0,
  personaOncePerSession: true,
  // 请求保护：writeHourly/writeDaily 只管私信；commentHourly/commentDaily 管
  //   评论、收藏、点赞、投币、发弹幕这些对外动作
  risk: { minGapMs: 1500, readHourly: 600, readDaily: 3000, writeHourly: 12, writeDaily: 30, writeGapSec: 120, dmGapSec: 60, commentHourly: 12, commentDaily: 30 },
  persona: {
    name: '<角色名>',
    ownerTitle: '你',      // 助手怎么称呼使用者
    selfClaim: '我',       // 助手怎么自称
    diaryTitle: '今日摘要', // diary show 的标题（想用自己的口吻就改这里）
  },
  preferences: {
    like: ['AI 工具与插件', '鬼畜与怀旧向剪辑', '猫咪', 'Live2D/模型'],
    dislike: ['带货', '擦边', '标题党', '纯搬运'],
    // 搜索设置（设置页「兴趣搜索设置」）
    //   排序：click=按播放量 / totalrank=B站默认综合 / pubdate=按发布时间
    searchOrder: 'click',
    // 起始时间档：从这一档开始往后逐档放宽，最远到时间窗数组的最后一档（5 年）
    //   3d / 1w / 1m / 1y / 3y / 5y / all（all = 不带时间参数搜一次）
    searchWindow: '1w',
    // 最低弹幕数：0 = 不限制；留空按默认 10
    searchMinDm: 10,
    // 每个兴趣最多几条（1–20）
    searchPer: 2,
    // 补到满：勾上时忽略 exploreCount，用本轮输出条数补满
    exploreFill: false,
    // 不补满时，缺兴趣视频时补充几条（0–100）
    exploreCount: 1,
  },
  notify: { type: 'none', url: '', template: 'text', cmd: '' },   // none | desktop | webhook | command（见 commands/notify.mjs）
  aliases: [],                  // 历史昵称（兜底用；当前昵称仍从 nav 动态读）
  // 使用者本人（分享型评论要 @ 的人）：mid 用于白名单/查询，name 用于正文里的 @昵称
  // （acc/info 查询会风控，所以 name 缓存一份；改过就用 thread 的 `@到:` 验一下）
  owner: { mid: '', name: '' },
  quota: { shareDaily: 3 },
  // 「标尺」（2026-10-18 加）：分享前必须打分，不到 share.minScore 就是"今天没有值得发的"（合法结果）
  share: { aiCommentGuard: false, aiThreshold: 30, enabled: true, via: 'dm', minScore: 13, silentAfterDays: 3 },  // 分享型（@主人）开关与评分阈值
  // 倾听（2026-10-18 补默认值，与设置页对齐）：评论区与私信
  // 2026-10-24 改默认：\u8bc4\u8bba\u76d1\u542c\u9ed8\u8ba4\u5173\u3001\u79c1\u4fe1\u76d1\u542c\u9ed8\u8ba4\u5f00 \u4f46\u95f4\u9694 60 \u79d2
  //   原因：新装的号多半是刚创的小号 \u2014\u2014 \u957f\u65f6\u95f4\u76d1\u542c\u662f\u98ce\u63a7\u7684\u5934\u53f7\u98ce\u9669 \u2717
  //   \u60f3\u5f00\u5c31\u53bb\u8bbe\u7f6e\u9875\u6253\u5f00 \u2713 \u9ed8\u8ba4\u4e0d\u66ff\u4ed6\u4eec\u6253\u5f00 \u2717
  listen: LISTEN_DEFAULTS,
  // 作息：windows[] = 每天允许醒来的时段（每个窗口 = 一次机会）；maxWakesPerDay 缺省 = 窗口数（硬上限 3）
  night: { windows: [{ start: '20:00', end: '24:00', wakes: 1 }], skipChance: 0.3, minGapMin: 10, maxVideos: 5 },
}

export function withoutRetiredListening(cfg){
 const listen={...cfg.listen};for(const key of ['live','liveRoom','liveScope'])delete listen[key]
 return {...cfg,listen}
}

const merge = (base, over) => {
  const out = { ...base }
  for (const [k, v] of Object.entries(over || {})) {
    out[k] = (v && typeof v === 'object' && !Array.isArray(v)) ? merge(base[k] ?? {}, v) : v
  }
  return out
}

let cache = null

// 旧设置的扁平键 bw_cfg_xxx → 新位置 pipeline.xxx。
// 两处并存会让「界面上没勾、后台按 all 跑」这类矛盾出现，所以在这里一次性搬完并写回文件。
const LEGACY_PIPELINE = {
  bw_cfg_deepReadMax: 'deepReadMax',
  bw_cfg_minDm: 'minDm',
  bw_cfg_windows: 'windows',
  bw_cfg_perKeywordPool: 'perKeywordPool',
  bw_cfg_minPlay: 'minPlay',
  bw_cfg_multiPartThreshold: 'multiPartThreshold',
  bw_cfg_multiPartPerRound: 'multiPartPerRound',
  bw_cfg_relatedTakeMax: 'relatedTakeMax',
  bw_cfg_relatedMinPlay: 'relatedMinPlay',
}

function migrateLegacyPipeline(user) {
  const pipeline = { ...(user.pipeline ?? {}) }
  let moved = 0
  for (const [legacyKey, field] of Object.entries(LEGACY_PIPELINE)) {
    if (user[legacyKey] === undefined) continue
    if (pipeline[field] === undefined) pipeline[field] = user[legacyKey]
    delete user[legacyKey]
    moved += 1
  }
  if (!moved) return user
  user.pipeline = pipeline
  try {
    fs.copyFileSync(configPath, configPath + '.bak-legacy')
    fs.writeFileSync(configPath, JSON.stringify(user, null, 2) + '\n')
  } catch { /* 写不回去就只在内存里生效 */ }
  return user
}

/** 读取合并后的配置（带缓存）。 */
export function config({fresh=false}={}) {
  if (cache&&!fresh) return cache
  let user = {}
  try { user = JSON.parse(fs.readFileSync(configPath, 'utf8')) } catch { /* 没配置就用默认 */ }
  user = migrateLegacyPipeline(user)
  cache = withoutRetiredListening(merge(DEFAULTS, user))
  cache.__hasUserFile = Object.keys(user).length > 0
  return cache
}
