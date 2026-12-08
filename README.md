# DSH B 站陪伴底座（dsh-bili-whale）

一套运行在 [DeepSeek Harness](https://github.com/deepseek-ai)（DSH）里的 B 站陪伴底座。仓库默认示例是一条「鲸鱼」，但不限定单一角色：名字、称呼、自称、人设与表情包都可以替换，多实例也能各自使用独立人设。

角色会按作息自己醒来，找片、看片、看懂内容，把有来源的发现写进两本日记，把值得的分享给你；
长期记忆、心情与分享欲由真实经历推动，也会在聊停后留一点余温、在久未联系时主动找你。

- 不是"定时发评论的机器人"：没有素材就不说话，判断不了就不发
- 不是"聊天窗口套壳"：浏览、记忆、心情、日记、分享都是独立的后台流程，DSH 关掉窗口也照跑
- 不是黑盒：每条记忆、每个话题、每次发言都带来源事件与可核对的引用

> 插件运行在你自己的机器上，账号凭据只落在本机 `~/.bili-ai/credentials.json`，不上传任何地方。
> 这里说的「活人感」不是冒充真人，而是有来源地记、允许沉默、表达有边界。公开互动仍建议明确披露 AI 辅助运营身份。

---

## 从 0.1.x 到 1.1.0

| 阶段 | 主要变化 |
| --- | --- |
| 0.1.x | 自主作息、六路看片、双日记、评论与直播监听，搭起后台生活闭环 |
| 0.2.x | 加入主人私信与身份注入，角色开始拥有只对你说话的通道 |
| 0.3.x | 收藏、沉默与反馈回流进入浏览和表达，不再只是定时执行 |
| 0.4.x | 自定义人设、多窗口、请求保护与扫码登录逐步完善 |
| 1.0.x | 稳定调度与持久化，补齐来源记忆、心情 / 分享欲、证据边界和公开互动约束 |
| 1.1.0 | 成为可替换人设与表情的通用陪伴底座；新增窗台足迹、聊后余温，并精简提示词与记忆渲染 |

---

## 目录

- [从 0.1.x 到 1.1.0](#从-01x-到-110)
- [能力](#能力)
- [安装](#安装)
- [第一次配置](#第一次配置)
- [设置菜单](#设置菜单)
- [她会怎么过日子](#她会怎么过日子)
- [她的足迹 / 窗台](#她的足迹--窗台)
- [记忆、心情与分享欲](#记忆心情与分享欲)
- [日记](#日记)
- [主动联系你](#主动联系你)
- [命令行工具](#命令行工具)
- [数据与文件位置](#数据与文件位置)
- [安全约定](#安全约定)
- [常见问题](#常见问题)
- [开发与贡献](#开发与贡献)

---

## 能力

### 她会看

| 能力 | 说明 |
| --- | --- |
| 选题 | `feed` / `discover` 按你配置的口味捞候选，排除看过的、评论过的、不喜欢的 |
| 读文字 | `subtitles` 拉官方字幕（WBI 签名、带时间戳、支持多分 P 采样）、`comments` 读热评 |
| 真看画面 | `watch-video` 取直链 → 下载 → ffmpeg 抽帧 → 九宫格 → 交给模型看图 |
| 画面分享 | 精选帧存进窗台并可发给你；使用稳定 `assetId` 与 `dm --asset`，不向模型暴露本机绝对路径 |
| 一条龙 | `debrief` 封面 + 简介 + 字幕 + 弹幕热区 + 热评 + 抽帧，一次拿全 |
| 找片流水线 | `round` / `batch-debrief` + `tools/local/` 下的选片、并发深读、标签统计与相关推荐 |

### 她会记

- **长期记忆**：从真实经历（收到的话、看过的视频、发过的言）归纳成有来源的记忆，带引用片段，可审计
- **记忆系统**：类型 / 版本 / 适用场景 / 召回开关 / 生命周期齐全；旧版归档不删除，整理与复核分离
- **动态记忆**：记忆有类型、可见性、适用场景、召回开关与生命周期（当前/近期/情景/稳定偏好/理解）
- **有界上下文**：每次只按场景检索需要的部分，不把整本日记塞进 prompt
- **跨会话续接**：浏览会话与私信会话各自持久，重启后接着聊；记忆与日记永远共享

### 她会过日子

- **生物钟**：按配置的时间窗随机挑时刻醒来，不整点、有跳过的权利
- **心情**：被真实经历推动（发现、被理解、受挫…），衰减有半衰期
- **分享欲**：遇到值得分享的内容会累积，到阈值才开口；被覆盖核对否决会退回
- **两本日记**：一本给你看，一本给自己看
- **窗台足迹**：精选帧、预约、新鲜话口袋与熟店，按天回看最近的生活
- **自我预约**：最多 3 个活跃槽，每天最多 2 次，间隔至少 60 分钟；到点自己回来
- **自主活动**：主动浏览、公开动态、主动私信（补话 / 久未联系）

### 她会说话

| 出口 | 说明 |
| --- | --- |
| 公开评论 | 点赞/收藏/评论，可 @ 你；带评分卡、理由与匿名可见性回读 |
| 二级回复 | `comment --root/--parent`；别人找你时走草稿审核队列 |
| 私信 | 只发主人、必须互关；多段私信、图文私信 |
| 动态 | 纯文字 / 图文动态，可编辑；可 @ 提及 |
| 弹幕 | 直播间按"只回主人 / 只回艾特她的"两种范围回复 |
| 表情包 | 内置 42 张 480×480 默认素材（连同目录与说明共 44 个配套文件），开箱即用，也可在 `~/.bili-ai/stickers/` 替换或扩充 |
| 推送 | 报备与日记摘要走 `notify`：私信 / webhook / 自定义命令 |

---

## 安装

**环境要求**：DSH；Node.js `^22.13.0 || >=23.4.0`（推荐 Node 24 LTS）；抽帧需要 `ffmpeg`（不装也能只用文字浏览）。

```powershell
git clone https://github.com/Alterssss/dsh-bili-whale.git
cd dsh-bili-whale
npm ci
dsh plugin --profile desktop add "link:$PWD"
```

重启 DSH，进入 **设置 → 养鱼**。

装完先跑一次体检：

```powershell
node tools/bili.mjs deps      # cookie / ffmpeg / Node / 数据目录
node tools/bili.mjs selftest  # 配置、登录态、调度器、日记状态
```

**升级**：替换源码目录（或 `git pull`）后重启 DSH。配置目录、凭据目录与 `whale-life` 记忆数据都不会被动，不需要记忆迁移。`chat.followup` 继续沿用原开关；主动分享的 24 小时新鲜度是代码闸门，无需新增配置。人设可用 `BILI_WHALE_PERSONA` 指定，表情目录可在 `~/.bili-ai/stickers/` 中替换或扩充。

---

## 第一次配置

1. **扫码登录**：设置页「角色与账号」→ 扫码，登录你要养的那个号
2. **填主人**：填你的 B 站 UID 与昵称（她只认这个号是你的）
3. **填口味**：`明日方舟`、`猫咪`、`Live2D/模型`… 加上你不想看的词
4. **定作息**：一个或多个时间窗（例如 `04:06–04:09`），每窗醒来次数
5. **选分享出口**：私信 or 公开评论 @ 你
6. **开监听**（可选）：评论回复、你的私信
7. **跑一次手工验证**：`node tools/bili.mjs night plan` 看今晚会不会醒

---

## 设置菜单

主要配置字段分 6 组：

| 分组 | 内容 |
| --- | --- |
| **她是谁** | 名字、怎么称呼你、自称、人设 |
| **你（主人）** | 主人的 UID / 昵称、她的 UID / 昵称 |
| **口味** | 爱看的关键词、不想看的词 |
| **作息** | 时间窗、跳过概率、每轮候选条数 |
| **日记** | 公开与私人日记的文件及查看入口 |
| **工具链** | 工作目录、工具路径 |

其余开关（监听、分享额度、自主活动、聊天与动态）在各自的子面板里；保存后 `调度器` 会在下一次 tick 使用新值，多数不需要重启。

- **完全禁止公开发言（设置里的「禁止公开评论」）**：默认不勾选（`life.publicComment=true`）；勾选后写入 `false`，评论 CLI、发送守卫和实际派发都会以 `PUBLIC_COMMENT_DISABLED` 拒绝；公开浏览行为规则同时要求不发弹幕、动态。若分享方式是公开评论，页面会提示公开评论分享也被一并禁止。
- **待审核回复**：查看她准备回复别人的草稿，每 30 秒刷新；点「发」批准发送，点「删」拒绝并移除草稿，均走既有待审接口。
- **记忆新鲜度**：「记忆、线程与长期运行管理」顶部显示最近主人消息归纳状态、最新 / 最老待处理年龄、主事件 / sent 背景积压、今日 committed / attempts、运行阶段与失败重试；旧后端缺少 freshness 字段时显示 `—`。「立即保鲜」单飞优先处理新事件，请求中或 worker 运行中自动禁用；今日额度用尽时明确提示已用 / 每日额度与明天自动继续；「归档」只做冷存储整理，不等于完成归纳。
- **公开互动披露**：建议开启公开评论或动态功能的使用者，在 B 站账号简介显著位置注明「由 AI 辅助运营」，并留存人类维护者联系方式。

---

## 她会怎么过日子

一次典型的夜晚：

```
按作息醒来
  → 读两本日记（知道昨天想过什么）
  → 选题（按口味与新鲜度）
  → 五条粗看：字幕 / 简介 / 热评
  → 二三条深读：抽帧看图
  → 写下今天的日记（公开 + 私人各一段）
  → 值得的那条：发出去（评论 / 私信 / 动态）
  → 报备给你（说了什么、在哪说的）
  → 收工
```

**她有不看的权利**：跳过概率可配，跳过也会写日记并说明理由。
**迟到唤醒**：未触发且未唤醒的 wake 计划可在预定时间后 10 分钟内补投并记录迟到时长；skip、未来或已触发计划不走宽限。
**冷却分源**：唤醒后的 8 分钟冷却只约束下一次唤醒，主动分享后的 6 分钟冷却只约束主动分享；主人来信和仍在工作单独判断，动态与日记不再被唤醒冷却挡住。
**时长与条数都有上限**：每次最多 5 条候选、深读 2–3 条、分享有每日额度；撞到平台频率限制会退避并报备。

---

## 她的足迹 / 窗台

插件页的独立「她的足迹 / 窗台」把最近的生活整理成三层，默认读取最近 7 天，手动刷新，不轮询大状态：

1. **窗台**：活着的精选帧、个人预约、新鲜话口袋与熟店。精选帧使用稳定 `assetId`，缺图有占位；预约显示模糊时间与纸条，不用完成率或逾期指标催促。
2. **今天与昨天**：按天分组的生活化短足迹，最新条目在前，显示本地最近刷新时间；广告与已静默回复默认折叠。
3. **审计详情**：点击单条后才展开 BV、分 P、时间点、rpid、可见性与事件 ID，不默认铺原始 JSON。

窗台使用独立 shelf 事件存储，旧我按版本投影。单帧相册会滚动清理并保护预约引用帧；抽帧按短片整片、长片分段、超长默认跳过三档执行。自我预约最多 3 个活跃槽、每日最多 2 次、两次至少间隔 60 分钟，可改期、划掉或完成。

```powershell
node tools/bili.mjs footprints --days 7
node tools/bili.mjs footprints --today
node tools/bili.mjs footprints --todo
node tools/bili.mjs footprints --json
node tools/bili.mjs shelf list
node tools/bili.mjs shelf appoint --when "明天晚上" --target "<BV或话题>" --note "想再看一眼"
node tools/bili.mjs shelf snooze <itemId> --when "后天下午"
node tools/bili.mjs shelf done <itemId>
node tools/bili.mjs shelf drop <itemId>
```

精选帧通过 `dm --asset <assetId>` 发送，不向模型暴露本机绝对路径；普通表情图片仍走 `dm --pic <路径>`。视频、评论与日记在面板中按纯文本渲染，外链只允许 HTTP(S)。

---

## 记忆、心情与分享欲

三件事互相独立，但都来自**真实发生过的内容**：

```
真实经历（收到的消息 / 看过的视频 / 发过的言）
   ├─ 记忆：后台归纳成条目，带来源事件与逐字引用
   ├─ 心情：分析这批经历带来的情绪变化（可正可负，可全为空）
   └─ 分享欲：值得分享的内容形成"话题"，话题推高分享欲
```

- **双池保鲜**：按北京时间（Asia/Shanghai）零点日界计数，同一 formation worker 内分 fresh / debt 选批池，优先最近 24 小时新事件与主人消息并推进历史还账；普通主人对话轮次在末尾静默 5 分钟后才进入自动选批。committed 占用每日有效额度，attempts 单独计数，失败事件独立退避
- **按轮聚合**：`sent` 先归一渠道（`bili-dm` → `dm`），再按同渠道、同 taskId 或与接收事件的 ±10 分钟距离作为背景附带，保留原始事件 ID；超过配对窗口的孤立 `sent` 由存储层收束，不调用模型、不单独形成记忆
- **因果、反证与情境（A2 / A3 / A4）**：平台明确 `replyTo` 才写 `causedBy`，纯时间邻近只写 `relatedTo`；同情境反证按 `baseId` / `baseVersion` 修订或置 disputed，不同情境按 `scope.scenes` 共存并分别召回
- **上下文预算**：默认 6000 个 Unicode 码点，心情与沉默状态等 affect 行也计入预算；记录省略项，强制规则超预算会阻断生成，不静默截断
- **心情表达**：每轮投递注入当前心情与沉默状态，以 `eager`、`easy`、`steady`、`lazy`、`frustrated`、`quiet` 六档心境和篇幅、口癖与感叹号、表情包、新话题四项旋钮调整表达；公开场景隐藏私人引文和沉默天数
- **半衰期与边界**：默认心情半衰期为 16h（可配置 1–48h）；沉默和连续跳过只带来轻度、有上限的负向波动，主人拒绝、边界与停止机制独立，不转化为情绪惩罚
- **话题与关联锚点**：只有全部来源都是公开材料的话题才可进入"公开分享"投影；积压话题结合尝试次数、到期压力、心情与到期时间排序；`sent.data` 补齐 `planId`、`topicId`、`requestId` 关联锚点
- **主会话起草底座**：`createInitiativeSession` 支持预览、确认、防重复提交与持久化恢复；本版尚未接线宿主适配器，仍沿用原后台路径，不代表主会话发送已启用
- **动态跳过**：夜间计划的 `skipChance` 可随低心情或沉默期小幅上调；显式配置为 0 时保持 0，调整原因随计划保存
- **偏好与主人约定**：明确表达且通过 review 的偏好可参与选片排除或加分；长期规则要求 `longTerm=true`，短期偏好或约定可用 `expiresAt` 限定有效期，到期不再生效；最近最多 5 条有效约定注入 browse 唤醒提示，不自动核销完成状态
- **主动草稿回退**：cat-draft 的 edit 阶段预算为 8000 tokens；编辑截断、非法 JSON 或字段无效时回退 generate 原文，仍须通过覆盖核对才发送
- **Windows 写入恢复**：affect claim 的 checkpoint 重命名遇 `EPERM` 时进行三次短退避重试（50 / 150 / 400ms），事务不重放；持续占用会明确报 `AFFECT_CLAIM_RETRY_EXHAUSTED`
- **覆盖核对**：评论真的讲到了这个话题，才把它结算为已表达；没讲到会退回并延迟
- **有界记忆渲染**：发送给模型的 `pattern` / `understanding` 投影只保留 `id/version/type/subject/text/scope/status/epistemic`，剥离审计字段；通用代码不内置特定角色称呼，旧记忆清理属于运行态数据操作，不随通用仓库分发。磁盘原始记忆与来源事件保留。
- **重复上下文去重**：`recentOutbound` 与 `currentExchange` 的相同文本只保留最新一条，工作段去掉多余 `phase` 包装
- **不做的事**：无素材就不发、判断不了就不说、不为了产出硬加分

---

## 日记

两本，互相独立：

| 文件 | 给谁看 | 特点 |
| --- | --- | --- |
| `whale-diary.md` | 给你 | 散文体正文 + 可核对引用 |
| `whale-diary-private.md` | 她自己 | 不加滤镜，不主动推给你 |

- 由**后台日记工作器**从真实来源生成（公开来源与私人来源分开）
- 两个 Markdown 是**从已提交日记事件派生的视图**，可随时重建（`life diary-render`）
- 私人日记取消每日篇数上限，保留 30 分钟冷却与来源防抖；公开日记维持每日 4 篇上限
- **单向只读记忆回响**：日记与 debrief 通过 `tools/lib/memory-echo.mjs` 从既有记忆的 recall 段读取最多 3 条、每条最多 200 字的材料，不写事件、不改状态；debrief 可用 `--scene private-reply|public-recommendation` 选择回响场景，默认公开。日记仍不进入 `learningKinds`，不会回灌为长期记忆
- 日记统一从两个 Markdown 文件或插件页「她的足迹 / 窗台」查看，不再提供私信推送开关；私人日记永不主动推送。旧配置残留 `diary.push` 时，保存设置不会报错，也不会破坏其他字段

```powershell
node tools/bili.mjs diary show            # 最近的公开日记
node tools/bili.mjs diary show --private  # 她自己的那本
node tools/bili.mjs life diary-status     # 开关、文件路径、游标、当日用量
node tools/bili.mjs debrief <BV> --scene private-reply  # 私人场景的只读记忆回响
```

### 从旧版本升上来（旧的两本手写日记）

旧版本的两本日记是**手写的**，里面常有约定总表、进度、看过表、分享校准。新版不会覆盖它们，也不会自动把它们塞进新记忆。
三条可选的做法（互不冲突）：

```powershell
# ① 当"只读档案"留着，随时按场景检索原文（推荐先做这一步）
node tools/bili.mjs life migrate --apply                  # 快照进 archive（旧文件字节不变，可重复执行）
node tools/bili.mjs life bind-legacy whale-diary.md        # 绑定成可读来源（默认 private）
node tools/bili.mjs life legacy-recall private-reply '{"keyword":"看过"}'

# ② 把想保留的句子写成 observed 事件 → 进归纳（归纳只吃 observed/video-read/sent/received/activity-result）
#    文件里写 {"text":"…","data":{"visibility":"private"}}
node tools/bili.mjs life observe observe.json --origin=legacy-unverified

# ③ 把旧本子里的段落搬进新日记（新日记是从事件派生的视图，原文用词不会被改写）
node tools/bili.mjs life diary diary-import.json
```

> 迁移不会把旧叙事变成"事实记忆"：`life migrate` 只做快照（`legacy-narrative` / 未验证），
> 归纳不会吃它；要进长期记忆，得走 ② 或人工确认。

---

## 主动联系你

三种"她先开口"，都由代码强制的开关与额度约束：

| 类型 | 触发 | 约束 |
| --- | --- | --- |
| **聊后余温** | 回复后随机 10–18 分钟回看，25 分钟失效 | 沿用唯一 `chat.followup` 开关；在当前私信上下文有话头才接茬，没话头安静结束；新消息作废旧轮次；两次成功余温至少间隔 45 分钟，受 `chat.dailyMax` 与 23:00–09:00 夜间静默约束 |
| **久未联系** | 距上次互动 ≥ 配置小时数 | 安静时段（23:00–09:00）不打扰 |
| **公开动态** | 最近 24 小时有真实读片记录 + 概率 | 每日最多 1 条；同一来源只建一单 |

主动私信**不受作息窗口限制**（作息只决定她今晚要不要看视频），但仍受安静时段与每日额度约束。

后台主动分享只从公开素材挑话题，话题创建时间与来源素材都必须处于 24 小时新鲜度窗口内；新话题有效期为 1 天，选择、积压与计划复核都会检查。对话内容只用于聊后余温和久未联系，不会隔一段时间被当成新分享。普通私信回复不领取分享话题，也不进入话题覆盖核对。

`share.via` 只决定唤醒浏览产生的分享出口：`share.via=comment` 时公开评论与独立主动私信仍按各自条件工作。聊后余温不依赖分享开关，也不刷新普通主动分享的冷却时间；普通主动分享仍使用原有的冷却与日额度。

---

## 命令行工具

所有能力都在 `tools/bili.mjs` 下，`.mjs` 可直接被 agent 调用。

<details>
<summary>查看命令清单</summary>

**看、听与选**

```
feed / discover / round / batch-debrief / config
watch / watch-video / subtitles / comments / video / debrief
audio / motion
search / covers / whois / recon
```

**说**

```
comment / reply-draft / comment-del / comment-digest / comment-await / watch
dm / dm-batch / dm-await
dynamic / dynamic-image / dynamic-edit / check-dynamic / check-mention
like / follow / fav / likes
```

**记忆与生活**

```
life / expression / behavior / stickers / corpus / diary / memory
shelf / footprints / night / quota / thread / check-comment / notify
```

**运维**

```
deps / selftest / traffic / session / ai-share
```

</details>

### 音频、运动与只读记忆检索

```powershell
node tools/bili.mjs audio --bvid <BV> [--page 1] [--keep] [--top 5] [--jumps 3] [--curve] [--json]
node tools/bili.mjs motion --bvid <BV> [--page 1] [--keep] [--top 5] [--fps 5] [--json]

node tools/bili.mjs memory search <词…> [--any] [--limit 20] [--context 1] [--json] [--dir 目录]
node tools/bili.mjs memory stats [--dir 目录] [--json]
```

- `audio` 用 ffmpeg 分析 EBU R128 响度曲线、静音段与突然变响点；`motion` 用 `signalstats YDIF` 分析运动强度、静止段与淡入淡出。两者只读视频内容，无新增 npm 依赖。
- 两者优先复用 `~/.dsh/shots/video/<bvid>-<cid>.mp4`；含 cid 的旧时间戳文件只作只读兜底。0 字节文件、不含 cid 的旧文件和其他分 P 的文件不会复用。
- `memory search` 默认要求多个词在同一行都出现，`--any` 改为任一词命中。`--limit` 为 1–200（默认 20），`--context` 为 0–20（默认 1）。
- 检索范围只有 `whale-diary.md`、`whale-diary-private.md`、`whale-memory-index.md`，不搜对话记录，也不替代现有 life reader / life search。`--dir` 可指定目录，也可用 `WHALE_MEMORY_DIR`；默认读取 `~/.dsh/whale-life/`。

写操作一律两段式：

```powershell
node tools/bili.mjs comment <BV> --message "…" --dry   # 只打印请求
node tools/bili.mjs comment <BV> --message "…" --go    # 真的发
node tools/bili.mjs check-comment <rpid>               # 回读复核
```

---

## 数据与文件位置

| 路径 | 内容 |
| --- | --- |
| `~/.dsh/bili-whale.config.json` | 配置（可用 `BILI_WHALE_CONFIG` 覆盖） |
| `~/.bili-ai/credentials.json` | 登录凭据（**不要外传**） |
| `~/.bili-ai/persona.md` | 她专属的人设（可用 `BILI_WHALE_PERSONA` 覆盖） |
| `~/.dsh/whale-life/<账号+主人指纹>/` | 记忆库、事件流、两本日记 |
| `~/.dsh/whale-listen.json` | 监听游标 |
| `~/.dsh/whale-scheduler.json` | 调度器健康（`lastTickAt` 是它真在跑的判据） |
| `~/.dsh/shots/` | 抽帧、封面、字幕缓存 |
| `~/.bili-ai/stickers/` | 可选的表情包覆盖目录（`index.json` + `small/`）；不存在时自动使用插件自带的 `stickers/`，见 [stickers/README.md](stickers/README.md) |

`DSH_HOME` 可用来自定义根目录；工具链与插件读同一个根。多实例可用 `BILI_WHALE_PERSONA` 分别指定人设文件路径；设置页读写、唤醒注入与上下文边界指纹都使用这一路径，不设置时沿用表中的默认文件。

---

## 安全约定

这套工具**故意**把危险动作做成需要两次确认：

```
① 写操作必须显式 --dry（只打印）或 --go（真的发）
② 发之前先 session 确认是哪个号
③ 发之后必须 check-comment / thread / history 回读
④ 一次一条；批量、定时、多房间铺量不是它的用途
⑤ 撞到平台频率限制（10031 / 12051 / 12015）立刻退避并报备
```

**凭据只在本机**：不写进日志、不写进评论、不写进动态、不外传。
**不冒充人类**：可以扮演自定义角色，但不会用角色去骗人。

---

## 常见问题

**Q：装完设置页没反应？**
A：`node tools/bili.mjs selftest` 看配置/登录态；再确认 DSH 里插件已启用、`~/.dsh/whale-scheduler.json` 的 `lastTickAt` 在增长。

**Q：她一直不说话？**
A：正常。没素材、没到阈值、判断不值得分享都会导致不说话。查 `life affect-status`（心情/分享欲/话题数）与 `quota status`（额度）。

**Q：二维码生成失败？**
A：本项目已内置 QR 编码器（不依赖宿主解析 CJS 包）。若仍失败，`deps` 会给出具体原因。

**Q：想让她只用文字不抽帧？**
A：设置里关掉画面通道，或调用时加 `--no-frames`；抽帧需要 `ffmpeg`。

**Q：会不会自动发东西？**
A：所有"她先开口"的能力默认关闭或受额度约束；主动动态默认关，开启后每日最多 1 条，且要求本轮真的看过视频。

**Q：怎么让她发表情包？**
A：仓库自带 42 张 PNG（连同目录与说明共 44 个配套文件，`stickers/`，480×480）。运行时优先读 `~/.bili-ai/stickers/`，没有就自动回退到插件自带目录，新用户无需先复制。
然后 `stickers list` 看目录、`stickers get 开心` 取路径，再给 `dm` / `comment` 传 `--pic`。没有合适的图就别硬配。

---

## 开发与贡献

### 安装与自检

```powershell
npm ci
node tools/bili.mjs selftest
```

### 正式配置基线（只读对比）

`docs/production-profile.json` 给出正式推荐值。`diff-config.mjs` 只比较基线中列出的键，默认读取 `~/.dsh/bili-whale.config.json`，可用 `BILI_WHALE_CONFIG` 指定其他配置；不写配置、不读取凭据，也不输出非基线键。

```powershell
node scripts/diff-config.mjs
node scripts/diff-config.mjs --json
```

### 完全离线回归

```powershell
node --unhandled-rejections=strict scripts/verify-affect-topics.mjs
node --unhandled-rejections=strict scripts/verify-social-dynamic.mjs
node --unhandled-rejections=strict scripts/verify-formation-heal.mjs
node --unhandled-rejections=strict scripts/verify-core-smoke.mjs
node --unhandled-rejections=strict scripts/verify-diary-quota.mjs
node --unhandled-rejections=strict scripts/verify-p2-prs.mjs
node --unhandled-rejections=strict scripts/verify-traffic-lock.mjs
node --unhandled-rejections=strict scripts/verify-at-root.mjs
node --unhandled-rejections=strict scripts/verify-public-comment-gate.mjs
node --unhandled-rejections=strict scripts/verify-p4-workers.mjs
node --unhandled-rejections=strict scripts/verify-client-ui.mjs
node --unhandled-rejections=strict scripts/verify-pr-88.mjs
node --unhandled-rejections=strict scripts/verify-pr-87.mjs
node --unhandled-rejections=strict scripts/verify-dsh-compat.mjs
node --unhandled-rejections=strict scripts/verify-rfc-baseline.mjs
node --unhandled-rejections=strict scripts/verify-mood-injection.mjs
node --unhandled-rejections=strict scripts/verify-initiative-session.mjs
node --unhandled-rejections=strict scripts/verify-preference-commitment.mjs
node --unhandled-rejections=strict scripts/verify-memory-echo.mjs
node --unhandled-rejections=strict scripts/verify-formation-freshness.mjs
node --unhandled-rejections=strict scripts/verify-affect-resilience.mjs
node --unhandled-rejections=strict scripts/verify-scheduler-resilience.mjs
node --unhandled-rejections=strict scripts/verify-diary-push-diag.mjs
node --unhandled-rejections=strict scripts/verify-fs-resilience.mjs
node --unhandled-rejections=strict scripts/verify-diary-push-limit.mjs
node --unhandled-rejections=strict scripts/verify-chat-afterglow.mjs
node --unhandled-rejections=strict scripts/verify-crossday-shelf.mjs
node --unhandled-rejections=strict scripts/verify-dm-noise.mjs
node --unhandled-rejections=strict scripts/verify-footprints-ui.mjs
node --unhandled-rejections=strict scripts/verify-frame-capture.mjs
node --unhandled-rejections=strict scripts/verify-memory-dehydrate.mjs
node --unhandled-rejections=strict scripts/verify-old-self-projection.mjs
node --unhandled-rejections=strict scripts/verify-pocket-echo.mjs
node --unhandled-rejections=strict scripts/verify-shelf-store.mjs
```

这些脚本使用临时目录与测试夹具，不读取真实 B 站凭据，也不访问真实 B 站。`verify-affect-topics.mjs` 按上面的方式直接运行，不要添加 `--repair` 参数。

另有一条既有跨版本回归，除 Node.js 依赖外还需要本机可用的 `ffmpeg`；其中网络交互由夹具模拟：

```powershell
node --unhandled-rejections=strict scripts/verify-79-81-85.mjs
```

以上合计 35 套离线回归入口；其中 `verify-79-81-85.mjs` 额外需要本机可用的 ffmpeg。

### 发版完整性校验

```powershell
node --unhandled-rejections=strict scripts/check-release.mjs
node --unhandled-rejections=strict scripts/check-release.mjs <新release.zip>
```

第一条检查当前仓库；第二条检查正式发版流程生成的新 zip，也可传入已解压目录。脚本只校验文件、版本与离线回归是否完整，不生成 zip。

- **提交 PR 前**：说明改了什么、为什么、怎么验的（贴命令与输出）
- **不要提交**：账号凭据、`whale-life` 数据、抽帧缓存、个人日记
- **行为规范**（给 agent 看的场景规则）在 `behavior/`，改之前先读一遍 `BEHAVIOR.md`
- **架构**：`lib/` 是宿主侧（调度器、唤起、投递、日记/归纳/心情工作器），`tools/` 是 CLI 与数据层，`vendor/` 只有内置 QR 实现

---

## License

MIT。见 [LICENSE](LICENSE) 与 [NOTICE.md](NOTICE.md)。
