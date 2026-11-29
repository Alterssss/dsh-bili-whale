# Phase 1.5 后首批 PR 最小冲突合入方案

目标：按 **#90 → #82 → #84** 合入，只处理功能契约和真实冲突，不顺手重构。本文是后续操作指引，本轮不修改主线业务代码，也不执行 PR 合并。

基线说明：初筛时三条 PR 对 `main@10af44cd4b8249de064e4b662aa2b8e73fb0c58e` 均为 GitHub `clean`。Phase 1.5 真机分支合入后，必须重新 fetch / rebase，不能沿用旧的 `clean` 结论。

## 一、总原则与顺序

1. 从已经通过 Phase 1.5 真机验收的提交建立单独集成分支，记录基线 SHA；不要直接在 `main` 上边改边试。
2. 每次只合入一条 PR，完成该条的冲突处理与验证后再进入下一条。
3. **先 #90**：确定视频原片的新缓存命名契约。
4. **再 #82**：只新增 audio / motion 能力，修正文档参数形式，并适配 #90 缓存；不重写现有 debrief / watch 流程。
5. **最后 #84**：保留独立 Markdown 只读检索，不改写 1.0.2 已有的 life reader / life search；解决公共 CLI 的命令表叠加。
6. 三条 PR 的说明、测试数只作为参考；合入后的结果以当前集成分支实测为准。

建议每步保存一个可回退点：

```bash
git status --short
git diff --check
```

如果 Phase 1.5 已改到同一文件，先保留 Phase 1.5 已验收行为，再把 PR 的新增能力叠加进去；不要用 PR 侧整文件覆盖。

---

## 二、#90：先确定原片缓存契约

### 2.1 应保留的改动

- `tools/commands/bili-watch.mjs`：原片名由 `<bvid>-<时间戳>.mp4` 改为 **`<bvid>-<cid>.mp4`**。
- 已存在文件且大小与 `durl[0].size` 一致时复用；`--refresh` 强制重下。
- `tools/lib/watch-options.mjs`：接受 `--refresh` 并返回 `refresh: true`。
- 抽帧图片仍保留时间戳，不与固定原片名混用。

### 2.2 合入后必须固定的规则

```text
DSH_HOME/shots/video/<bvid>-<cid>.mp4
```

- `bvid + cid` 共同定位分 P 内容；不能只用 bvid。
- #90 是这条规则的唯一来源；#82 不再另造原片命名规则。
- 两种旧格式必须区分：#90 替换前的主线文件是 `<bvid>-<时间戳>.mp4`（不含 cid）；#82 当前查找的旧缓存是 `<bvid>-<cid>-<时间戳>.mp4`（含 cid）。两者均不迁移、不批量删除，但只有后者可作为 #82 的只读兜底；前者不得按 bvid 匹配给某个 cid，以免分 P 串片。
- #82 自己下载的 DASH 中间文件仍分别放在 `shots/audio/`、`shots/motion/`，不要改名成 #90 的 `shots/video/` 文件。

### 2.3 #90 验证

```bash
node --check tools/commands/bili-watch.mjs
node --check tools/lib/watch-options.mjs
node --unhandled-rejections=strict scripts/verify-79-81-85.mjs
```

另用临时输出目录做一次受控下载复用验证：首次生成固定名原片，第二次命中“复用上次下载”，第三次加 `--refresh` 确认重新下载。没有真实下载环境时，该项明确记为未验证，不用静态推断冒充实测。

---

## 三、#82：文档参数与缓存适配

#82 可以在 #90 后保持功能独立，但要处理 **一个文档契约问题 + 一个缓存契约问题**。这两处完成前不要合入。

### 3.1 参数统一：以代码已有的 `--bvid` 为准

**决定：本轮只支持并公开 `--bvid <BV>`，不给命令解析器增加位置参数分支。**

原因：两个新增命令的实现和命令内注释已经要求 `--bvid`；统一文档只需改少量文字。若同时支持位置参数，会额外涉及参数解析、布尔开关顺序和 `tools/lib/cli-args.mjs`，不再是最小合入。

#### A. 修改 PR #82 描述中的四条示例

将：

```bash
node bili.mjs audio  BV1xxxxxxxxx
node bili.mjs audio  BV1xxxxxxxxx --top 3
node bili.mjs motion BV1xxxxxxxxx
node bili.mjs motion BV1xxxxxxxxx --top 3 --fps 5
```

改为：

```bash
node bili.mjs audio  --bvid BV1xxxxxxxxx
node bili.mjs audio  --bvid BV1xxxxxxxxx --top 3
node bili.mjs motion --bvid BV1xxxxxxxxx
node bili.mjs motion --bvid BV1xxxxxxxxx --top 3 --fps 5
```

#### B. 修改 `tools/bili.mjs` 的两条命令说明

把 `audio` / `motion` 描述里的 `<BV>` 改为 `--bvid <BV>`。目标文本：

```js
audio: ['commands/audio.mjs', '听声音（纯 ffmpeg，零依赖）：响度曲线（EBU R128）、静音段、突然变响点：--bvid <BV> [--keep] [--top 5] [--jumps 3] [--curve] [--json]'],
motion: ['commands/motion.mjs', '看运动（纯 ffmpeg，零依赖）：运动强度曲线（signalstats YDIF，自动扣本片基线）：--bvid <BV> [--keep] [--top 5] [--fps 5] [--json]'],
```

#### C. 明确不在本轮做的事

- 不把 `audio <BV>` / `motion <BV>` 继续写在 README、帮助或示例里。
- 不改 `translateNamed()`；它当前对未登记命令原样透传，`--bvid` 可直接到达新命令。
- 不为了兼容旧示例而新增一套位置参数测试。若以后确实需要位置参数，再单独提 PR。

### 3.2 缓存统一：新固定名优先，旧时间戳只读兜底

#82 当前在两个命令中都用以下匹配：

```js
f.startsWith(`${bvid}-${cid}-`) && f.endsWith('.mp4')
```

它只能找旧时间戳文件，找不到 #90 的 `<bvid>-<cid>.mp4`。分别修改 `tools/commands/audio.mjs` 与 `tools/commands/motion.mjs` 的本地原片查找块，使用同一段逻辑：

```js
const shotsDir = dshPath('shots', 'video')
let source = null
try {
  const files = fs.readdirSync(shotsDir)
  const fixed = `${bvid}-${cid}.mp4`
  const legacy = files
    .filter(f => f.startsWith(`${bvid}-${cid}-`) && f.endsWith('.mp4'))
    .sort()
  const hit = files.includes(fixed) ? fixed : legacy.at(-1)
  if (hit && fs.statSync(path.join(shotsDir, hit)).size > 0) {
    source = { kind: '本地原片', file: path.join(shotsDir, hit) }
  }
} catch {}
```

具体取舍：

- **固定名优先**：与 #90 的写入路径完全一致。
- **旧文件兜底**：`.sort().at(-1)` 取字典序最后的 ISO 时间戳；只读复用，不删除旧文件。
- **空文件不复用**：避免把中断留下的 0 字节文件当素材。
- 两个文件各放这段小逻辑即可。本轮不要再抽一个公共 cache 模块，避免扩大改动面。
- 找不到本地原片时，继续走 #82 原有 DASH 下载分支，不改变下载、清理和 `--keep` 语义。

### 3.3 #82 验证

```bash
node --test tests/audio-parse.test.mjs tests/motion-parse.test.mjs
node --check tools/commands/audio.mjs
node --check tools/commands/motion.mjs
node tools/bili.mjs help
node --unhandled-rejections=strict scripts/verify-79-81-85.mjs
```

`node tools/bili.mjs help` 的输出必须显示 `audio` / `motion`，且两者都写 `--bvid <BV>`，不再出现仅写 `<BV>` 的示例。

缓存至少覆盖三种临时目录夹具：

| 已有文件 | 期望选择 |
|---|---|
| 只有 `<bvid>-<cid>.mp4` | 固定名文件 |
| 固定名 + 多个旧时间戳文件 | 固定名文件 |
| 只有多个旧时间戳文件 | 最后一个时间戳文件 |
| 固定名为 0 字节，另有有效 DASH 下载路径 | 不复用空文件，进入下载分支 |

随后各跑一条短片的 audio / motion 真实 ffmpeg 冒烟；若缺真实素材或网络，标记未验证。

---

## 四、#84：最后叠加只读记忆检索

### 4.1 冲突处理

`tools/bili.mjs` 是三条 PR 中 #82 与 #84 的公共修改文件。合入 #84 时，命令表必须同时保留：

```text
watch-video / debrief（原主线）
audio / motion（#82）
feed / quota / likes（原主线）
memory（#84）
selftest / deps / diary（原主线）
```

不要用 #84 分支的 `tools/bili.mjs` 覆盖集成版。若产生冲突，按当前主线顺序逐项保留命令，只加入：

```js
memory: ['commands/memory.mjs', '在自己写过的东西里找一句话（只搜两本日记 + 记忆索引，纯 fs 零依赖）：search <词…> [--any] [--limit] | stats'],
```

`tools/commands/memory.mjs` 是新增文件，正常不应有文本冲突；若 Phase 1.5 已新增同名命令，先停止合入并做职责对照，不直接覆盖。

### 4.2 与当前 life 记忆体系的最小共存方式

本轮保留 #84 的独立定位：

- `life search`：继续负责结构化 life 事件与现有可见范围。
- `reader()` / `memory-catalog` 等：继续负责当前记忆体系。
- `memory search`：只做 `whale-diary.md`、`whale-diary-private.md`、`whale-memory-index.md` 的 Markdown 字面相检索。

本轮不把 #84 重写到 life reader，也不让它修改状态。帮助和输出继续明确“只搜三类 Markdown，不搜对话记录”，避免把字面未命中解释成事实不存在。

### 4.3 合入前补两个数字参数校验

当前 `--limit` / `--context` 直接 `Number()`，非法值会产生 `NaN`，导致空结果或异常行为。用安全整数校验替换这两处赋值；以下逻辑可直接放入现有位置：

```js
const integerOption = (name, fallback, min) => {
  const raw = args.get(name)
  if (raw === undefined) return fallback
  if (typeof raw !== 'string' || !/^\d+$/.test(raw)) return null
  const value = Number(raw)
  return Number.isSafeInteger(value) && value >= min ? value : null
}
const limit = integerOption('limit', 20, 1)
const context = integerOption('context', 1, 0)
if (limit === null || context === null) {
  console.error('--limit 须为 ≥1 的安全整数；--context 须为 ≥0 的安全整数')
  await done(2)
}
```

删除原来的：

```js
const limit = Math.max(1, Number(args.get('limit') ?? 20))
const context = Math.max(0, Number(args.get('context') ?? 1))
```

### 4.4 #84 验证

在临时目录分别放置三类 Markdown，覆盖公开、私人和多账号子目录，然后运行：

```bash
node tools/bili.mjs memory search 关键词 --dir <临时目录>
node tools/bili.mjs memory search 关键词 --dir <临时目录> --any --json
node tools/bili.mjs memory stats --dir <临时目录>
node tools/bili.mjs memory search 关键词 --dir <临时目录> --limit abc
node tools/bili.mjs memory search 关键词 --dir <临时目录> --context -1
node tools/bili.mjs help
```

期望：前三条正常；后两条参数错误均退出 2，且不能输出伪造的正常搜索结果；help 同时存在 `audio`、`motion`、`memory`。

---

## 五、三条全部合入后的总验收

```bash
node --test tests/audio-parse.test.mjs tests/motion-parse.test.mjs
node --unhandled-rejections=strict scripts/verify-core-smoke.mjs
node --unhandled-rejections=strict scripts/verify-79-81-85.mjs
node --unhandled-rejections=strict scripts/check-release.mjs
git diff --check
```

再执行一次全量 JS/MJS 语法检查。随后用正式发布流程生成 zip，并对**生成的新 zip**运行：

```bash
node scripts/check-release.mjs <新release.zip>
```

验收记录必须分清：离线解析测试、ffmpeg 真实素材、真实 B 站请求、真实 zip、当前操作系统。未跑的项目逐项列为未验证。

## 六、停止条件

出现以下任一情况，不继续叠加下一条 PR：

- Phase 1.5 已改变相同功能契约，无法仅保留新增部分。
- #90 的固定名缓存未被 #82 正确识别。
- #82 文档仍展示位置参数，或实际 `--bvid` 调用无法启动。
- #84 合入后 `audio` / `motion` 命令从 help 消失。
- 任一新增文件在 release zip 中缺失，或 `node --check` 失败。
- 为解决冲突需要重写 scheduler、lifeStore、listener 或 Phase 1.5 已真机验收的业务链路。
