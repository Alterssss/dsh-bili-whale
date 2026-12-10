import {pipelineConfig,chooseVideos,eligibleVideo,videoDuration,interestEvidence,isInterest,interestGroup,fairOrder,ageDays,browsingRank} from '../local/pipeline-config.mjs'
import {apiGet} from '../lib/bili-api.mjs'
import { favoriteItems } from '../lib/favorites.mjs'
import { HOME } from '../lib/paths.mjs'
import { preferenceMatches, preferenceSearch, buildPreferenceGroups, segmenterStatus } from '../lib/feed-preferences.mjs'
import { legacyVideoIndex } from '../lib/legacy-index.mjs'
import { lifeStore } from '../lib/life-runtime.mjs'
const life = lifeStore()
import {affectBrowsing,affectInterestOrder} from '../lib/affect-engine.mjs'
import { guardedFetch as fetch } from '../lib/traffic.mjs'
// 选题器：照"她自己的偏好"挑今天该看什么。**只读**，不产生任何对外动作。
//
// 用法: node feed.mjs [--n 6] [--per 2] [--pool 30]
// 数据来源：~/.dsh/whale-diary.md 的「爱看」一行（偏好关键词）+「看过的」表格（防重复）
//          + commented-videos.md（已评论过的视频也排除）
//
// 为什么这么做（2026-10-14 主人定的方向）：主人要的是"有日子的鱼"，
// 所以"看什么"不该由别人喂，而该由她自己的偏好决定 —— 偏好写在日记里，这个脚本只负责照它去捞。
import fs from 'node:fs'
import path from 'node:path'
import { config } from '../lib/config.mjs'
import crypto from 'node:crypto'
import { dshPath } from '../lib/paths.mjs'


const argv = process.argv.slice(2)
const opt = {}
for (let i = 0; i < argv.length; i += 1) {
  if (argv[i].startsWith('--')) opt[argv[i].slice(2)] = argv[i + 1]?.startsWith('--') ? true : argv[++i] ?? true
}
// 元信息核验预算 1000——这个上限只当格式校验（防坏值），
//   实际封顶交给搜索预算 max(24, N) 与 N 本身；作者默认 40 是自用场景口径，运行时在此覆盖，
//   pipeline-config.mjs（作者共享配置文件）保持原样不动。
const pipeline={...pipelineConfig(), maxMetadata:1000}
// --n 不卡 20——用户配多少最多就是多少。
//   配套：搜索预算 = max(24, N) 自动跟随；元信息核验预算提到 1000（见下），只当格式校验。
const N = Number(opt.n ?? 6)
if(!Number.isInteger(N)||N<1)throw Error('--n 必须为 ≥1 的整数')
// 搜索设置进界面：排序、起始时间档、每兴趣上限、补充条数
const PREF = config().preferences ?? {}
const SEARCH_ORDER = ['click','totalrank','pubdate'].includes(PREF.searchOrder) ? PREF.searchOrder : 'click'
const WINDOW_DAYS = { '3d':3, '1w':7, '1m':30, '1y':365, '3y':1095, '5y':1825 }
const SEARCH_WINDOW = PREF.searchWindow === 'all' || WINDOW_DAYS[PREF.searchWindow] ? PREF.searchWindow : '1w'
// 起始档 → 一直降到时间窗数组末尾（默认 5 年）；不限 = 一次不带时间参数的搜索
const LADDER = (()=>{
 if(SEARCH_WINDOW==='all')return [null]
 const cap=WINDOW_DAYS[SEARCH_WINDOW]
 const i=pipeline.windows.findIndex(d=>d>=cap)
 return i<0?[pipeline.windows.at(-1)]:pipeline.windows.slice(i)
})()
// 每兴趣上限：命令行 --per 优先，其次设置页，最后旧默认 2
// 这里只取“用户想填的值”，真正生效的上限还要和公平份额取小（见 searchKeywords 之后）
const uiPer = Number(PREF.searchPer)
const requestedPer = opt.per !== undefined ? Number(opt.per) : (Number.isInteger(uiPer) && uiPer >= 1 && uiPer <= 20 ? uiPer : 2)
if(!Number.isInteger(requestedPer)||requestedPer<1||requestedPer>20)throw Error('--per 必须为 1–20')
// 补全：勾「补到满」时补到本轮条数，否则按设置页条数（默认 1）
const exploreFill = PREF.exploreFill === true
const exploreCount = Number(PREF.exploreCount)
const EXPLORATION_MAX = exploreFill ? N : (Number.isInteger(exploreCount) && exploreCount >= 0 ? Math.min(200, exploreCount) : pipeline.explorationMax)
// 选择阶段另用一份配置：探索额度用界面值，不限时间时不设年龄上限
const selectionConfig = {...pipeline, explorationMax: EXPLORATION_MAX, noAgeLimit: SEARCH_WINDOW === 'all'}
// 2026-10-22 调（主人问「feed 是不是筛得太严」）：不是严 ✗ 是池子太小 ✗
//   实测同一时刻：pool=30 → 只出 3 条且全是碎屑 ✗
//                 pool=60 → 出满 5 条，两条 DSH/AI 相关 + 两条猫咪 + 一条示例偏好 ✓
//   代价：每个关键词多抓几条（搜索请求数不变 ✓ 只是每页多取几条 ✓）
const POOL = Number(opt.pool ?? 200)
if(!Number.isInteger(POOL)||POOL<1||POOL>1000)throw Error('--pool 必须为 1–1000')

const diary = dshPath('whale-diary.md')
// 2026-10-18：审计表挪到 `~/.bili-ai/` ✓（原来写死作者机器路径 ✗ 换机器就写不进去，静默失效 ✗）
const audit = path.join(HOME, '.bili-ai', 'commented-videos.md')

// ── 偏好与"看过"名单：都从日记里读 ──
let prefs = [...(config().preferences?.like ?? [])]   // 偏好来自统一配置（首选）
let dislike = [...(config().preferences?.dislike ?? [])]
let seen = new Set(life.read().events.filter(e=>e.kind==='video-read').map(e=>e.target))
for(const file of [diary,audit]){
  const index=legacyVideoIndex(file,life.dir)
  // Legacy inferred interests are not promoted into reviewed constraints.
  for(const bv of index.seen)seen.add(bv)
}

try {
  const ledger=JSON.parse(fs.readFileSync(path.join(HOME,'.bili-ai/quota.json'),'utf8'))
  for(const row of ledger.log??[])if(row.type==='comment'&&/^BV:BV[0-9A-Za-z]{10}$/.test(row.target??''))seen.add(row.target.slice(3))
} catch(e) {if(e.code!=='ENOENT')throw Error('评论账本无法读取，停止选题以免重复分享')}

const cred = JSON.parse(fs.readFileSync(path.join(HOME, '.bili-ai', 'credentials.json'), 'utf8'))
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
const H = { 'user-agent': UA, referer: 'https://search.bilibili.com/', cookie: `SESSDATA=${cred.sessdata}; bili_jct=${cred.bili_jct}; buvid3=${cred.buvid3}` }
const MIXIN_TAB = [46,47,18,2,53,8,23,32,15,50,10,31,58,3,45,35,27,43,5,49,33,9,42,19,29,28,14,39,12,38,41,13,37,48,7,16,24,55,40,61,26,17,0,1,60,51,30,4,22,25,54,21,56,59,6,63,57,62,11,36,20,34,44,52]
const keyOf = (u) => u.slice(u.lastIndexOf('/') + 1, u.lastIndexOf('.'))
const nav = await (await fetch('https://api.bilibili.com/x/web-interface/nav', { headers: H })).json()
const mixin = MIXIN_TAB.map((i) => (keyOf(nav.data?.wbi_img?.img_url ?? '') + keyOf(nav.data?.wbi_img?.sub_url ?? ''))[i]).join('').slice(0, 32)
const wbi = (p) => {
  const wts = Math.round(Date.now() / 1000)
  const q = Object.keys({ ...p, wts }).sort().map((k) => `${encodeURIComponent(k)}=${encodeURIComponent(String(k === 'wts' ? wts : p[k]).replace(/[!'()*]/g, ''))}`).join('&')
  return `${q}&w_rid=${crypto.createHash('md5').update(q + mixin).digest('hex')}`
}

const explicitKeywords=argv.flatMap((v,i)=>v==='--kw'&&argv[i+1]&&!argv[i+1].startsWith('--')?[argv[i+1]]:[])
// 兴趣与检索词分开——
//   searchPreferences = 兴趣名单（PER/interestTarget/元信息除数/洗牌袋的分母与身份，永不被关键词去重吃掉）
//   searchPlan        = 实际要执行的搜索任务；同一检索词只保留第一个归属（first-owner），
//                       避免共享词被两个兴趣重复搜索，也避免一条视频被两个兴趣重复计数
//   preferenceKeywords 已是 jieba 分词（feed-preferences.mjs）；jieba 装不上时降级整句，两者数值相等。
//   不再 slice(0,6)：第 7 条以后的兴趣不再被静默丢掉，改由搜索预算封顶。
const preferenceGroups=buildPreferenceGroups(explicitKeywords.length?explicitKeywords:prefs)
const searchPreferences=[...new Set(preferenceGroups.map(group=>group.preference))]
const rawPlan=preferenceGroups.flatMap(group=>group.keywords.map(keyword=>({preference:group.preference,keyword})))
const seenKeywords=new Set()
const searchPlan=rawPlan.filter(item=>!seenKeywords.has(item.keyword)&&seenKeywords.add(item.keyword))
const searchKeywords=searchPlan.map(item=>item.keyword)   // 旧消费点兼容：语义=实际检索词列表

// 每兴趣上限 = min(用户值, 公平份额)
//   公平份额 M = ceil(本轮条数 / 实际参与搜索的兴趣数)；用户值只能往下压，不能超过 M
//   否则界面填 10 就真的每个兴趣 10 条，一个兴趣可能吃满整个池子
// 分母从"词数"换成"兴趣数"——拆词后一个兴趣会有多个词，
//   按词数算会把每个兴趣的份额压到残废；三处（PER/interestTarget/元信息除数）必须同源。
const fairSharePerInterest = Math.max(1, Math.ceil(N / Math.max(1, searchPreferences.length)))
const PER = Math.min(requestedPer, fairSharePerInterest)
// 兴趣最多能贡献几条；到顶就不必再把时间档搜完
const interestTarget = Math.min(N, searchPreferences.length * PER)

// 2026-10-23 改（主人：feed 27 秒太久 ✗）：
//   以前 6 个词 × 2 种排序 = 12 次搜索 ✗ 加上请求保护层的 1500ms → 18 秒 ✗
//   现在每个词只搜一种排序，按词交替 click / pubdate ✓ → 6 次 ✓
//   （两种排序都还覆盖着 ✓ 只是每个词只取一种 ✓ 池子小一点但候选够了 ✓）
// 上面“按词交替 click / pubdate”代码里并没实现——原代码每个词只传 pubdate，从未交替
// 2026-10-23：搜索结果按「关键词+排序」缓存 10 分钟 ✓
//   动机：一晚她可能跑两次 feed ✗ 第二次完全一样 ✓ 没必要再打 6 次请求 ✓
//   10 分钟够短，不会让她一直看同一批东西 ✓
const SEARCH_CACHE = path.join(HOME, '.bili-ai', 'feed-search-cache.json')
const SEARCH_TTL_MS = 10 * 60 * 1000
// ── 兴趣轮转：洗牌袋────────────────────────────────
// 解决：兴趣数 X 大于本轮条数 Y 时，固定顺序只会搜前 Y 个兴趣，后面的永远轮不到。
// 做法：把兴趣名单洗成“袋”，每轮按袋的顺序搜；用掉几个移除几个，袋空再洗。
// 保证：ceil(X/Y) 轮内每个兴趣都轮到一次，且每周期的顺序不同。
const ROTATION_FILE = path.join(HOME, '.bili-ai', 'feed-rotation.json')
function shuffled(list){
 const out=[...list]
 for(let i=out.length-1;i>0;i-=1){const j=Math.floor(Math.random()*(i+1));[out[i],out[j]]=[out[j],out[i]]}
 return out
}
function openInterestBag(interests){
 const listKey=crypto.createHash('sha256').update(interests.join('\n')).digest('hex').slice(0,16)
 let state={key:'',bag:[]}
 try{state=JSON.parse(fs.readFileSync(ROTATION_FILE,'utf8'))}catch{}
 if(state.key!==listKey||!Array.isArray(state.bag))state={key:listKey,bag:[]}
 // 袋里存“下轮优先”的兴趣；名单改过后剔掉已不存在的
 const priority=state.bag.filter(item=>interests.includes(item))
 // 优先级后面接本轮新洗的剩余兴趣，保证每轮都是完整名单
 const order=[...priority,...shuffled(interests.filter(item=>!priority.includes(item)))]
 return {
  order,
  // 本轮最后选中的兴趣之后的那些，下一轮优先；已给过机会的（包括没选上的）不重复抢占
  commit(selectedItems){
   let lastIndex=-1
   for(const item of selectedItems){
    if(!isInterest(item))continue
    const index=order.indexOf(item.kw)
    if(index>lastIndex)lastIndex=index
   }
   const remaining=lastIndex>=0?order.slice(lastIndex+1):[]
   // 原子写：先写临时文件再改名，避免和调度器同时跑时写坏
   try{
    fs.mkdirSync(path.dirname(ROTATION_FILE),{recursive:true})
    const tmp=ROTATION_FILE+'.tmp'
    fs.writeFileSync(tmp,JSON.stringify({key:listKey,bag:remaining}))
    fs.renameSync(tmp,ROTATION_FILE)
   }catch(error){console.error('（兴趣轮转状态写不进，下一轮会重复上一轮顺序：'+String(error.message).slice(0,60)+'）')}
  },
 }
}
// 实际搜索顺序：显式 --kw 按你给的顺序；否则用洗牌袋轮转
// 必须放在 openInterestBag / ROTATION_FILE 定义之后，否则会读到 TDZ 空值
// 袋按"兴趣"轮转而不是检索词——
//   一个兴趣拆出多个词时不能占两个袋位，否则多词兴趣被搜到的概率翻倍、单词兴趣被挤掉
const interestBag = explicitKeywords.length ? { order: searchPreferences, commit(){} } : openInterestBag(searchPreferences)
const searchOrder = interestBag.order
async function searchCached(kw, order, days) {
  const key = JSON.stringify([config().self?.mid,crypto.createHash('sha256').update(cred.sessdata??'').digest('hex'),kw,order,days])
  let store = {}
  try { store = JSON.parse(fs.readFileSync(SEARCH_CACHE, 'utf8')) } catch {}
  const hit = store[key]
  if (hit && Date.now() - Number(hit.at ?? 0) < SEARCH_TTL_MS) return hit.data
  // days=null 表示「不限」，不带 pubtime_begin_s / pubtime_end_s
  const params = { search_type: 'video', keyword: kw, order, page: 1 }
  if (days != null) { params.pubtime_begin_s = Math.floor(Date.now()/1000) - days*86400; params.pubtime_end_s = Math.floor(Date.now()/1000) }
  const j = await (await fetch(`https://api.bilibili.com/x/web-interface/wbi/search/type?${wbi(params)}`, { headers: H })).json()
  if (j && j.code === 0) {
    store[key] = { at: Date.now(), data: j }
    // 只留最近 40 条，别无限长 ✓
    const keys = Object.keys(store)
    if (keys.length > 40) { keys.sort((a,b) => (store[a].at??0) - (store[b].at??0)); for (const k of keys.slice(0, keys.length - 40)) delete store[k] }
    try { fs.writeFileSync(SEARCH_CACHE, JSON.stringify(store)) } catch {}
  }
  return j
}
const earlyExcluded=new Set(seen)
try{for(const x of favoriteItems(JSON.parse(fs.readFileSync(path.join(HOME,'.bili-ai','favorites.json'),'utf8')),config().self?.mid))if(x.bv)earlyExcluded.add(x.bv)}catch(e){if(e.code!=='ENOENT')throw Error('收藏账本无法读取')}
try{for(const x of JSON.parse(fs.readFileSync(path.join(HOME,'.bili-ai','feedback.json'),'utf8')).events??[])if(x.bv)earlyExcluded.add(x.bv)}catch(e){if(e.code!=='ENOENT')throw Error('反馈账本无法读取')}
const pool = []
// ── #3 更多来源（2026-10-18 加，Kimi 评审指出：只搜关键词 = 只刷"搜索"，不是刷 B 站）
//   --source search（默认）| popular（热门）| rank（排行榜）| all（三个都要）
const SOURCE_HOT = String((process.argv.find((a) => a.startsWith('--source=')) ?? '').split('=')[1] ?? '')
  || (process.argv.includes('--source') ? String(process.argv[process.argv.indexOf('--source') + 1] ?? 'all') : 'all')
async function fetchPopular() {
  const j = await (await fetch('https://api.bilibili.com/x/web-interface/popular?pn=1&ps=20', { headers: H })).json()
  for (const it of (j?.data?.list ?? [])) {
    pool.push({ bv: it.bvid, t: String(it.title ?? '').replace(/<[^>]+>/g, ''), d: Number(it.duration ?? 0),
      dm: Number(it.stat?.danmaku ?? 0), play: Number(it.stat?.view ?? 0), up: it.owner?.name ?? '', mid:String(it.owner?.mid??''), source:'popular',description:String(it.desc??''),tags:it.tag??'',kw: '热门',pubdate:Number(it.pubdate),parts:Number(it.videos??1) })
  }
}
async function fetchRank() {
  const j = await (await fetch('https://api.bilibili.com/x/web-interface/ranking/v2?rid=0&type=all', { headers: H })).json()
  for (const it of (j?.data?.list ?? []).slice(0, 20)) {
    pool.push({ bv: it.bvid, t: String(it.title ?? '').replace(/<[^>]+>/g, ''), d: Number(it.duration ?? 0),
      dm: Number(it.stat?.danmaku ?? 0), play: Number(it.stat?.view ?? 0), up: it.owner?.name ?? '', mid:String(it.owner?.mid??''), source:'rank',description:String(it.desc??''),tags:it.tag??'',kw: '排行',pubdate:Number(it.pubdate),parts:Number(it.videos??1) })
  }
}
// 关注的人发了什么（2026-10-18 加）：真人才会"刷关注"——只搜关键词等于只刷"搜索"，不像人
async function fetchFollowing() {
  const j = await (await fetch('https://api.bilibili.com/x/polymer/web-dynamic/v1/feed/all?type=video&page=1', { headers: H })).json()
  if (j?.code !== 0) throw new Error(`code=${j?.code} ${j?.message ?? ''}`)
  for (const it of (j?.data?.items ?? [])) {
    const a = it?.modules?.module_author
    const ar = it?.modules?.module_dynamic?.major?.archive
    if (!ar?.bvid) continue
    const dt = String(ar.duration_text ?? '')          // 形如 "05:23"
    const p = dt.split(':').map(Number)
    const secs = p.length === 2 ? p[0] * 60 + p[1] : p.length === 3 ? p[0] * 3600 + p[1] * 60 + p[2] : 0
    pool.push({ bv: ar.bvid, t: String(ar.title ?? '').replace(/<[^>]+>/g, ''), d: secs,
      dm: 0, play: Number(ar.stat?.play ?? 0), up: a?.name ?? '', mid:String(a?.mid??''), source:'following',description:String(ar.desc??''),tags:'',kw: '关注',pubdate:Number(a?.pub_ts),parts:1, dmExempt:true })
  }
}
async function loadExtraSources(){
try { if (SOURCE_HOT === 'popular' || SOURCE_HOT === 'all') await fetchPopular() } catch { console.error('（热门源取不到，跳过）') }
try { if (SOURCE_HOT === 'rank' || SOURCE_HOT === 'all') await fetchRank() } catch { console.error('（排行源取不到，跳过）') }
try { if (SOURCE_HOT === 'following' || SOURCE_HOT === 'all') await fetchFollowing() } catch (e) { console.error(`（关注源取不到，跳过：${String(e.message).slice(0, 60)}）`) }

}

// ── 反馈回流（2026-10-20 加，主人定：B 也做）────────────────────────────
//   feedback.json 里 kind='like' 的事件带 videoTitle → 对被赞视频【标题相似】的候选加权
//   相似度用字符二元组 Jaccard（中文不用分词也能用 ✓）
const FEEDBACK = path.join(HOME, '.bili-ai', 'feedback.json')
let likedEvents = []
try {
  const fb = JSON.parse(fs.readFileSync(FEEDBACK, 'utf8'))
  likedEvents = (fb.events ?? [])
    .filter((e) => config().life?.learnFromLikes === true && e && (e.kind === 'like' || (typeof e.note === 'string' && /BV[0-9A-Za-z]{10}/.test(e.note))))
    .filter((e) => String(e.videoTitle ?? '').trim())   // 没有标题的旧事件学不到东西，跳过 ✓
} catch { /* 没有反馈就零加权 */ }
const favBVs = new Set()
try {
  const fj = JSON.parse(fs.readFileSync(path.join(HOME, '.bili-ai', 'favorites.json'), 'utf8'))
  for (const x of favoriteItems(fj, config().self?.mid)) if (x?.bv) favBVs.add(x.bv)
} catch {}
const likedBVs = new Set()
try {
  const fb = JSON.parse(fs.readFileSync(FEEDBACK, 'utf8'))
  for (const e of (fb.events ?? [])) if (e?.bv) likedBVs.add(e.bv)
} catch {}
  // 抽主题词：拉丁词（≥2）+ 中文 3-4 字 n-gram（更具体，避免"我为/添加"这类噪音）
  // 为什么不比标题相似度（Jaccard）：实测"几乎改一个字"的两条标题相似度只有 0.036 ✗
  //   主题词方案能学到"dsh""示例偏好"这种真正跨标题复用的信号 ✓
  const STOP_WORDS = new Set(['我为', '添加', '开屏', '广告', '这个', '那个', '什么', '自己', '可以', '就是', '一个'])
  const ownerName = String(config().owner?.name ?? '')
  const learnTokens = (text) => {
    const out = new Set()
    // ⚠️ ownerName 为空时 new RegExp('') 会在每个字之间插空格 → 必须先判断 ✗（实测踩过）
    const base = ownerName ? String(text).replace(new RegExp(ownerName, 'g'), ' ') : String(text)
    const t = base.replace(/@\S+/g, ' ')
    for (const m of t.matchAll(/[A-Za-z][A-Za-z0-9]{1,}/g)) if (m[0].length >= 2) out.add(m[0].toLowerCase())
    for (const m of t.matchAll(/[\u4e00-\u9fa5]{2,}/g)) {
      const run = m[0]
      for (const n of [3, 4]) for (let i = 0; i + n <= run.length; i += 1) {
        const g = run.slice(i, i + n)
        if (!STOP_WORDS.has(g)) out.add(g)
      }
    }
    return [...out]
  }
  // 她自己收藏过的（favorites.json）也算"品味信号" ✓ 和"被赞过的"并列
  let favItems = []
  try {
    const fj = JSON.parse(fs.readFileSync(path.join(HOME, '.bili-ai', 'favorites.json'), 'utf8'))
    favItems = favoriteItems(fj, config().self?.mid).filter((x) => x && x.bv)
  } catch {}
  const learnedTokens = [...new Set([
    ...likedEvents.flatMap((e) => learnTokens(String(e.videoTitle ?? '') + ' ' + String(e.comment ?? ''))),
    ...favItems.flatMap((x) => learnTokens(String(x.title ?? '') + ' ' + String(x.reason ?? ''))),
  ])]
  const learnedHitsOf = (title) => learnedTokens.filter((tok) => title.toLowerCase().includes(tok)).length
  // 每条命中 +2.5，最多 +7.5（不压过偏好命中的主权重 ✓）
  const boostOf = (title) => Math.min(7.5, learnedHitsOf(title) * 2.5)

// ── 偏好命中与排序（2026-10-20 重写，主人定：不要对高播放量有偏向 ✗）────────────
//   旧：弹幕密度 + log10(播放)×3  → 大 UP 的爆款永远霸榜 ✗
//   新：log10(1+弹幕密度)×3 + 偏好命中×4 + 反馈学习×2.5（封顶 7.5）→ 播放量彻底移出 ✓
//   为什么密度要取 log：不取时"92 秒 15027 弹幕"那条得 163 分，偏好加满也压不过 ✗（实测）
const hitsOf = title => prefs.filter(preference => preferenceMatches(title, preference))
const densityOf = (x) => Math.log10(1 + x.dm / Math.max(30, x.d))
// 2026-10-20：排除她自己的视频（实测刷到过自己的《示例偏好成精了》✗ 别让自己看自己）
const selfName = String(config().self?.name ?? "")
// 2026-10-22 加（主人问「feed 是不是筛得太严」）：不是严 ✗ 是【没有质量下限】✗
//   实测：候选池 66 条 → 只出 3 条，其中 2 条是 0/1 播放的碎屑 ✓
//   注意：这不是给播放量加权 ✗（那条是主人 10-20 明确否掉的）
//   只是丢掉「几乎无人看过」的：播放<300 且 弹幕<3，且不是多偏好命中 ✓
const looksLikeJunk = (x) => x.play < 300 && x.dm < 3
const preferenceSnapshot=life.read()
const browsing=affectBrowsing(preferenceSnapshot.affect,Date.now(),{...life.policy.affect,enabled:life.policy.enabled&&!life.policy.paused&&!preferenceSnapshot.settings.paused&&life.policy.affect.enabled})
const allowedCandidate=x=>!dislike.some(p=>preferenceMatches(x.t,p))&&!earlyExcluded.has(x.bv)&&!life.preferences({title:x.t,author:x.mid,bvid:x.bv},'watch',preferenceSnapshot).excluded&&!(selfName&&String(x.up??'').includes(selfName))&&String(config().self?.mid??'')!==String(x.mid)&&(!looksLikeJunk(x)||hitsOf(x.t).length>=2)
const activeInterests=[...new Set((explicitKeywords.length?explicitKeywords:prefs).map(preferenceSearch).filter(Boolean))]
// 检索词 → 所属兴趣；检索词命中标题时，把该视频记到搜索来源兴趣名下
const keywordOwner=new Map(searchPlan.map(item=>[item.keyword,item.preference]))
const sharing=config().share?.via==='comment'&&config().share?.enabled!==false?affectInterestOrder(preferenceSnapshot.affect,activeInterests,Date.now(),{...life.policy.affect,enabled:life.policy.enabled&&!life.policy.paused&&!preferenceSnapshot.settings.paused&&life.policy.affect.enabled}):{keywords:activeInterests,shareReady:false,shareInterests:[]}
browsing.shareReady=sharing.shareReady;browsing.shareInterests=sharing.shareInterests
// 命中证据支持检索词放行——
//   原整句 AND 判定保留（共享模块 interestEvidence 零改动）；在其上独立补一条：
//   "搜索用的检索词真的出现在标题里"也算命中（记 fields:['searchKeyword']，可与其他证据区分）。
//   有意放宽：整句命中 OR 检索词命中标题；不是"搜到就算命中"，仍要求词在标题出现。
//   归属：视频记到搜索来源兴趣（kw）名下——否则来源兴趣的搜索产出全记到别的兴趣头上，来源兴趣会被饿死。
const annotate=x=>{
 const evidence=interestEvidence(x,activeInterests)
 if(x.searchKeyword){
  const owner=keywordOwner.get(x.searchKeyword)
  if(owner&&preferenceMatches(x.t,x.searchKeyword)&&!evidence.some(item=>item.preference===owner)){
   evidence.push({preference:owner,fields:['searchKeyword']})
  }
 }
 return {...x,interestMatches:evidence.map(e=>e.preference),interestEvidence:evidence}
}
const preliminary={...selectionConfig,minDuration:0,maxDuration:Number.MAX_SAFE_INTEGER}
const scoreOf = x=>densityOf(x)*3+hitsOf(x.t).length*4+boostOf(x.t)+life.preferences({title:x.t,author:x.mid,bvid:x.bv},'watch',preferenceSnapshot).boost
const verified=[],metadataSeen=new Set(),metadataGroups=new Map(),exploratory=[],trace=[],warnings=[]
// jieba 是可选依赖，装不上时整个管道退回整句模式——必须让这件事可见，而不是静默劣化
if(segmenterStatus()!=='jieba')warnings.push('jieba 未安装，兴趣走整句搜索（npm i @node-rs/jieba 后重新运行生效）')
// 搜索预算——按 searchCached 调用次数计（含缓存命中），不是 HTTP 请求数。
//   拆词后计划数=兴趣数×n 词×6 时间档，封顶防止请求失控；宁可 shortfall，袋轮转保证兴趣间公平。
// 预算下限 = 本轮条数——预算连 N 都盖不住时，"每条视频至少一次搜索机会"都没有，
//   兴趣视频注定凑不满、缺口全靠热门兜底，预算就失去意义。当前 --n 上限 20 < 24，此下限平时休眠，
//   n 上限或基准值将来变动时自动生效。
let searchCount=0
const MAX_SEARCHES = Math.max(24, N)
let searchBudgetExhausted=false
// 兴趣 → 该兴趣的检索词列表（词循环用）；first-owner 去重后某兴趣可能没有独立检索词，进循环前会警告
const planByPreference=new Map()
for(const item of searchPlan){
 if(!planByPreference.has(item.preference))planByPreference.set(item.preference,[])
 planByPreference.get(item.preference).push(item.keyword)
}
const selected=()=>chooseVideos(verified,{n:N,per:PER,config:selectionConfig,keywords:searchOrder,browsing})
const interestCount=()=>selected().filter(isInterest).length
function prioritize(rows){
 const ranked=rows.map(x=>({...x,_score:scoreOf(x),_tie:Math.random()})).sort((a,b)=>!browsing.duration?(ageDays(a)-ageDays(b)||b._score-a._score||a._tie-b._tie):pipeline.windows.findIndex(d=>ageDays(a)<=d)-pipeline.windows.findIndex(d=>ageDays(b)<=d)||Math.floor(b._score/4)-Math.floor(a._score/4)||browsingRank(b,browsing)-browsingRank(a,browsing)||ageDays(a)-ageDays(b)||a._tie-b._tie)
 return fairOrder(ranked,searchOrder)
}
async function verifyCandidate(x){
 const existing=verified.find(v=>v.bv===x.bv)
 if(existing){existing.sources=[...new Set([...(existing.sources??[]),x.source??'search'])];return}
 if(metadataSeen.has(x.bv)||metadataSeen.size>=pipeline.maxMetadata||!eligibleVideo(x,preliminary)||!allowedCandidate(x))return
 if(isInterest(x)){
  const group=interestGroup(x),used=metadataGroups.get(group)??0
  // 元信息每兴趣除数从"词数"换成"兴趣数"——
  //   拆词后词数膨胀会把每兴趣核验次数压残（9 词时 40/15≈2），按兴趣数分配才是作者的公平预算本意
  if(selected().filter(v=>isInterest(v)&&interestGroup(v)===group).length>=PER||used>=Math.max(1,Math.ceil(pipeline.maxMetadata/Math.max(1,searchPreferences.length))))return
  metadataGroups.set(group,used+1)
 }
 metadataSeen.add(x.bv)
 const response=await apiGet('https://api.bilibili.com/x/web-interface/view?bvid='+x.bv,H)
 if(response.code!==0){warnings.push(x.bv+' 元信息核验失败：'+String(response.message??response.code));return}
 const v=response.data
 const row=annotate({...x,t:String(v.title??x.t),description:String(v.desc??x.description??''),mid:String(v.owner?.mid??x.mid),up:v.owner?.name??x.up,parts:Number(v.videos??v.pages?.length??1),d:Number(v.pages?.[0]?.duration??v.duration??x.d),pubdate:Number(v.pubdate??x.pubdate),region:String(v.tname??''),tid:v.tid??null,sources:[x.source??'search']})
 if(!allowedCandidate(row)||!eligibleVideo(row,selectionConfig))return
 row._hits=hitsOf(row.t);row._score=scoreOf(row);verified.push(row)
}
// first-owner 去重的副作用要可见——某兴趣的词全被前面兴趣占了时，它会占配额却搜不到东西
for(const preference of searchPreferences){
 if(!(planByPreference.get(preference)??[]).length)warnings.push('兴趣没有可执行的独立搜索关键词：'+preference)
}
// Query every interest in a window before spending the shared metadata budget.
// 循环从"词"改成"兴趣 → 该兴趣的词"两层；kw 仍是兴趣身份（全链路不变），
//   searchKeyword 是实际检索词（命中放行/trace 用）；预算三层短路：全局目标 / 本兴趣配额 / 搜索预算。
for(const days of LADDER){
 if(searchBudgetExhausted)break
 if(interestCount()>=interestTarget||metadataSeen.size>=pipeline.maxMetadata)break
 const candidates=[]
 for(const preference of searchOrder){
  // 凑够兴趣就停，后面的兴趣留到下一轮（洗涤袋要的就是“没用到的不消费”）
  if(interestCount()>=interestTarget)break
  if(selected().filter(x=>isInterest(x)&&interestGroup(x)===preference).length>=PER)continue
  for(const keyword of planByPreference.get(preference)??[]){
   if(interestCount()>=interestTarget)break
   if(selected().filter(x=>isInterest(x)&&interestGroup(x)===preference).length>=PER)break
   if(searchCount>=MAX_SEARCHES){
    if(!searchBudgetExhausted){searchBudgetExhausted=true;warnings.push('已达到最大搜索预算，停止后续搜索')}
    break
   }
   let j
   searchCount+=1   // 含缓存命中也计数（口径：调用次数，简单可控）
   try{j=await searchCached(keyword,SEARCH_ORDER,days);if(j?.code!==0)throw Error(j?.message??('code='+j?.code))}
   catch(error){trace.push({preference,keyword,days,error:String(error.message)});warnings.push('搜索「'+keyword+'」失败，未按空结果处理');continue}
   const raw=j?.data?.result??[],rows=[]
   for(const it of raw.slice(0,Math.min(POOL,50))){
    const x=annotate({bv:it.bvid,t:String(it.title??'').replace(/<[^>]+>/g,''),description:String(it.description??it.desc??''),tags:it.tag??it.tags??'',d:videoDuration(it.duration),dm:Number(it.danmaku??0),play:Number(it.play??0),up:it.author,mid:String(it.mid??''),kw:preference,searchKeyword:keyword,source:'search',pubdate:Number(it.pubdate),parts:Number(it.videos??1)})
    if(!eligibleVideo(x,preliminary)||(days!=null&&ageDays(x)>days)||!allowedCandidate(x))continue
    pool.push(x)
    if(isInterest(x))rows.push(x);else exploratory.push(x)
   }
   const matched=rows.slice(0,pipeline.perKeywordPool)
   candidates.push(...matched)
   trace.push({preference,keyword,days,returned:raw.length,interestCandidates:matched.length})
  }
 }
 for(const x of prioritize(candidates)){await verifyCandidate(x);if(interestCount()>=interestTarget||metadataSeen.size>=pipeline.maxMetadata)break}
}
// Search attribution alone is not evidence of taste. Inspect a bounded set of ambiguous
// search results for full descriptions before consulting generic feeds.
if(interestCount()<interestTarget){
 const uniqueExploratory=[...new Map(exploratory.map(x=>[x.bv,x])).values()]
 const perKeyword=new Map(),ambiguous=prioritize(uniqueExploratory).filter(x=>{const count=perKeyword.get(x.kw)??0;if(count>=2)return false;perKeyword.set(x.kw,count+1);return true})
 for(const x of ambiguous){await verifyCandidate(x);if(interestCount()>=interestTarget||metadataSeen.size>=pipeline.maxMetadata)break}
}
// Hot/rank are an optional shared exploration pool, not two independent quotas.
if(selected().length<N&&EXPLORATION_MAX>0&&metadataSeen.size<pipeline.maxMetadata){
 const before=pool.length;await loadExtraSources()
 // 上游原生缺陷修复：补到探索上限就停，不再为凑 N 把元信息预算烧完
 const explorationSelected=()=>selected().length-selected().filter(isInterest).length
 for(const x of prioritize(pool.slice(before).map(annotate).filter(allowedCandidate))){if(selected().length>=N||explorationSelected()>=EXPLORATION_MAX||metadataSeen.size>=pipeline.maxMetadata)break;await verifyCandidate(x)}
}
const diversified=selected(),interestSelected=diversified.filter(isInterest).length
// 本轮最后选中的兴趣之后的那些，下一轮优先
interestBag.commit(diversified)
// 诊断：
//   keywords 字段保留但含义收紧为"实际检索词"（词条目的 selected 移除——拆词后"每词选中数"无定义，假数据比缺字段糟）；
//   新增 interests 按兴趣分组（配额/选中/搜索记录），PER/除数/轮转全部以兴趣为准；
//   searchCount 是 searchCached 调用次数（含缓存命中），不是 HTTP 请求数。
const diagnostics={browsing,searchOrder:SEARCH_ORDER,searchWindow:SEARCH_WINDOW,ladder:LADDER,interestOrder:searchOrder,interestSelected,explorationSelected:diversified.length-interestSelected,explorationMax:EXPLORATION_MAX,metadataUsed:metadataSeen.size,metadataLimit:pipeline.maxMetadata,metadataByInterest:Object.fromEntries(metadataGroups),searchCount,maxSearches:MAX_SEARCHES,searchBudgetExhausted,interests:searchPreferences.map(preference=>({preference,keywords:planByPreference.get(preference)??[],selected:diversified.filter(x=>isInterest(x)&&interestGroup(x)===preference).length,searches:trace.filter(item=>item.preference===preference)})),keywords:searchPlan.map(item=>({keyword:item.keyword,searches:trace.filter(entry=>entry.keyword===item.keyword)})),warnings}
if(opt.json){console.log(JSON.stringify({schema:'whale.discovery/1',items:diversified,n:N,shortfall:Math.max(0,N-diversified.length),keywords:searchKeywords,interests:searchPreferences,windows:pipeline.windows,diagnostics}));process.exit(0)}
console.error('[来源] 兴趣优先；探索合计最多 '+EXPLORATION_MAX+' 条')
console.log(`偏好（来自配置）: ${prefs.join(' · ')}`)
console.log(`反馈回流: 被赞 ${likedEvents.length} 条 · 她收藏 ${favItems.length} 条 → 学会 ${learnedTokens.length} 个主题词`)
console.log(`已看过/已评论过（已排除）: ${seen.size} 个 BV`)
console.log(`候选池: ${pool.length} 条 → 去重去已看后 ${verified.length} 条\n`)
console.log('兴趣候选 '+interestSelected+' 条；探索 '+(diversified.length-interestSelected)+' 条；缺口 '+Math.max(0,N-diversified.length)+' 条')
console.log(`今天可以看这几条（每兴趣最多 ${PER} 条，共 ${N} 条）：`)
const perKw = {}
let shown = 0
for (const x of diversified) {
  if (shown >= N) break
  perKw[x.kw] = perKw[x.kw] ?? 0
  // 多样性已在上一步做过 → 这里不再二次限流 ✓
  perKw[x.kw] += 1; shown += 1
  console.log(`  ${String(shown).padStart(2)}. ${x.bv}  ${String(x.d).padStart(4)}s  弹幕${String(x.dm).padStart(7)}  播放${String(x.play).padStart(9)}  ${x.t.slice(0, 40)}  @${x.up} ${x._hits.length ? "[" + x._hits.join("+") + "]" : ""}`)
}
console.log('\n看完跑：node bili.mjs debrief <BV>   → 然后把"想法"写进日记的「想说」区（不发）')
