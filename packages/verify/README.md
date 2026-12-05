# @video/verify —— 评审

把一条**已经渲好的成片**（或 Spec 工程）变成一堆**能定位、能修**的 Issue：

```
mp4 → 逐帧测量（亮度/锐度/直方图/字幕带/音量）
    → 切镜 + 信息增量事件
    → 8 条机检（硬门槛）
    → 证据帧（issue 的 timeMs 处）
    → VLM 六维（good-vido rubric，只做参考）
    → report.json + SUMMARY.md
```

`Issue = { id, chapterId, shotId, layerId?, stage, timeMs, severity, rule, evidenceFrame, evidencePath, suggestion, confidence }`，
其中 `stage` 是 `"still" | "video"`，`evidenceFrame` 是帧号（number|null），
`evidencePath` 是证据图/静帧路径（string|null）。
每条都能回到「章 / 镜头 / 图层 / 毫秒 / 一张图」，修复只改它指向的最小单元（design-v1.0 §10.3）。

**两条评审阶段**：

- `verify.stills`（本文件后半）：Spec + storyboard manifest（每镜 3 still）→ 静帧门；有 error 阻断 `render.video`。
- `verifyVideo`（上文 8 条机检 + VLM）：成片 mp4 → 视频评审；旧规则与旧测试全部保留。

## 跑

```bash
# 全部 17 条样本（无 VLM）
pnpm --filter @video/verify verify -- --input D:\Project\VedioCreation\videos --out out/samples --audit 20

# 带 VLM 六维（OpenAI 兼容的 vision 模型）
VERIFY_LLM_BASE_URL=https://ark.cn-beijing.volces.com/api/v3 \
VERIFY_LLM_API_KEY=... \
VERIFY_LLM_MODEL=doubao-...-vision \
pnpm --filter @video/verify verify -- --input D:\Project\VedioCreation\videos --out out/samples --audit 20

# 试跑两条
pnpm --filter @video/verify verify -- --only "002,069" --limit 2 --no-vlm
```

选项：`--sample-fps 6`、`--max-issues 40`（每条规则最多列出）、`--max-evidence 24`（每条视频证据帧预算）、
`--vlm-base-url/--vlm-model/--vlm-api-key`、`--audit 20`、`--audit-verdicts <file>`。

> 样本视频只读。所有产物写进 `packages/verify/out/`（已 gitignore）。

## 8 条机检：判据与实现

| # | 规则 | 机检怎么做 | 阈值 |
|---|------|-----------|------|
| 1 | 镜头 0.8–8s（口播可 12s） | 颜色直方图交集 <0.55 或结构差 >0.22 → 换镜；每个镜头量时长 | 口播判定 = 底部字幕带出现 ≥50% |
| 2 | 每 1.5–3s 一个信息增量 | 增量事件 = 剪切 / 色彩突变 / 运动突变 / 字幕换行 / 声音落点（4dB 起跳） | 只报 >3s 的空档（1.5s 是理想值，不是硬阈值） |
| 3 | 字幕不溢出 | 底部 32% 条带里找边缘计数形成的窄带，取 bbox；贴边才算溢出 | 左右 2%、底部 1.5%；连续 ≥0.3s；字幕带出现 <10% 视为 HUD 不判 |
| 4 | 无黑帧、无静音 >0.5s | 采样帧亮度 <20 且标准差 <10 连续 ≥0.2s；音频 100ms 窗口 <−40dBFS 连续 ≥0.5s | 见左 |
| 5 | −14 LUFS | `loudnorm` analysis 模式量 integrated loudness + true peak | ±1.5 LU 合格，±3 LU 升 error；峰 >−1 dBTP 提示 |
| 6 | 首 1.5s 出主题 | 前 1.5s 是否存在「够亮 + 有对比 + 锐度 ≥ 全片中位数一半」的帧 | 黑场占比 >50% 直接 error |
| 7 | 结尾 3s 有可截图帧 | 最后 3s 锐度；最后 0.5s 平均亮度 | 渐隐黑场 error；锐度 <中位数一半 warn |
| 8 | 主色 ≤3 | 5-bit RGB 直方图 + 贪心合并（距离 52，占比 ≥6%） | >3 个主色报 warn |

**为什么这些判据**：good-vido 的 17 条样本基线（ASL 0.65–5.76s、主色集中度、边缘密度、明度）
说明「数值高低本身没有好坏，只有与内容类型是否匹配」。所以机检只做**结构性问题**（越界、贴边、黑场、响度、空档），
风格/创意类判断交给 VLM 与人工——这样机检的每条 issue 都能指着同一帧说「这里确实有问题」。

### 复核（二次采样，只做减法）

6fps 采样下，同一色卡里的快切会漏检，最直接的后果是：
「20s 长镜头」其实是 4 个镜头、「15s 空档」其实是剪过 5 刀。

所以 `shot-duration`（仅 >8s 的长镜头）和 `info-increment`（空档）命中后，
会以 **12fps + 更松阈值** 把这一段重新解一遍（`src/confirm.ts`）：

- 找到内部切点 → 长镜头问题撤回；
- 找到内部变化（像素差 >0.08，或颜色变且像素差 >0.05）→ 空档问题撤回；
- 复核异常时保留原判（宁多报，不吞问题）。

复核只撤回、不新增；撤回数量写进 `checks[].measured.recheckSuppressed`，日志里也能看到
「复核 N 个窗口 · 撤回 M 条」。这也是把误报率压到 15% 以下的主要手段。

## verify.stills：分镜静帧门（M1）

```ts
import { verifyStills, verifyStillsAsync } from "@video/verify";

const gate = verifyStills({
  spec,                       // timed VideoSpec
  manifest,                   // render.storyboard 的 storyboard@1 manifest
  expectedPropsHash,          // 可选：当前 props hash；与 manifest 不一致直接拒绝
  shots,                      // 可选：block / visualClaim / textRole / transcript 补全
  dataClaims,                 // 可选：{ [shotId]: { values, source } }
  options: { fileExists },    // 可选：still 文件存在性注入（测试用）
});
if (!gate.pass) throw new Error(gate.errors.map((e) => e.detail).join("\n"));
```

输出 `StillGateResult = { gateId: "verify.stills", stage: "still", pass, issues, errors, warns, metrics, evidence, nextActions }`。
Runtime 的 `verify.stills` 端口可以直接用 `verifyStillsAsync()`（Promise 包装，逻辑相同）。

### 硬门（直接拒绝，不再跑规则）

| 条件 | 结果 |
|---|---|
| manifest 缺失 / `schemaVersion ≠ storyboard@1` | error `still-gate` |
| `manifest.pass = false` | error `still-gate`（附最多 3 条 scene error） |
| `expectedPropsHash` 与 `manifest.propsHash` 不同 | error `still-gate`（Spec 变了，旧 still 不可复用） |
| 某镜没有 manifest 记录 / still 数 ≠ 3 / 帧号越界 / 文件不存在 | error `still-gate` |

### 5 条规则

| rule | 判据 | 级别 | 复用 |
|---|---|---|---|
| `visual-anchor` | 每镜至少 1 个合格非文字锚点；纯文字 = error | error | `@video/render` 的 `specToProps` + `validateScene`（内部 `checkAnchor`） |
| `caption-duplication` | 画面标题/大字 vs 该镜口播字幕的字符 bigram 相似度；整句相同或 ≥0.8 = error，≥0.6 = warn；4–7 字短标签同阈值 | error / warn | 纯函数 `textSimilarity` |
| `archetype-repeat` | 同 block 连续 >2 = error；≥10 镜且 <3 种 block = warn | error / warn | manifest / scene.archetype |
| `reveal-late` | 主视觉最早入场 atFrame > 镜头 20% = error；晚于 S1（10%）= warn | error / warn | render 物理 scene 的 `motion.atFrame` + 3 张 still |
| `data-integrity` | `data-chart` 必须有 `来源：…`（或 slot=source）；给了 `dataClaims` 时数值必须逐项一致 | error / warn | 纯函数 |
| `overflow` | 文本超出槽位（`SCENE_TEXT_OVERFLOW` / `SCENE_TEXT_LIMIT`） | error | `validateScene` 的 `fitText` 结果 |

> 缺失 `block / visualClaim / textRole / scene` 时**降级为 warn**，不抛错、不崩。

### metrics

`shotCount / stillCount / passShots / failShots / errorCount / warnCount / textOnlyShots /
noAnchorShots / duplicateShots / lateRevealShots / dataUnverifiedShots / overflowShots /
maxBlockRun / blockKinds / anchorMinPct / anchorP50Pct / byRule`。

M1 集成测试：`test/stills.test.ts` 用 `buildM1Props()` + 真实 `buildStoryboardManifest()`
验证 6 个 block × 3 still 全通过；纯文字 / 复读 / 连续同 block / 溢出 / 无来源 chart 各有反例；
manifest 缺失 / still 缺失 / propsHash 变化各有拒绝用例。

## 证据图托管与 web 拼接（A 方案）

- `report.json` 里的 `evidencePath` **永远是相对 report 目录的 POSIX 路径**：`evidence/<videoId>/<file>.jpg`。
- verify **不提供静态文件服务、不开端口**；report 与 evidence 由 infra 一起上传/托管，目录结构不能拆开。
- 写报告前有闸门：`findUnsafeEvidencePaths()` 检查全部 `evidencePath` 与 `evidenceDir`，
  任何一条不合规就抛错、拒绝写报告（不会产出“看起来能用”的坏路径）。
- web/API 拼接用本包导出的 `resolveEvidencePath(reportDir, evidencePath)`，它按同一套规则拒绝：
  `..` 段、绝对路径、Windows 盘符、协议头（`http:` / `javascript:` 等）、反斜杠、空段、
  百分号编码穿越（`%2e%2e` / `%2f` / `%5c`）；解析后还会检查结果是否仍在 report 目录内。

```ts
import { resolveEvidencePath } from "@video/verify";

const file = resolveEvidencePath(reportDir, issue.evidencePath); // string | null
// 不合规 → 直接 throw；web 侧只需要 404/500 兜底，不必自己再写一遍规则
```

> `evidencePath` 与 `evidenceFrame` 同时为 `null` 或同时有值；
> `evidenceFrame` 是帧号，只给 agent；`evidencePath` 只给 web/API。

## VLM 六维（good-vido rubric）

- 锚点来自 `good-vido/SKILL.md` §三 与 `好视频定义_v1.md` §5.3，写成 `src/rubric.ts` 里的结构化数据。
- 输入：9 张按时间均匀采样的帧 + 机检实测（ASL / cuts/min / 字幕比例 / LUFS / 主色 / 已命中问题）。
- 输出：`{ scores: {topic,motion,texture,style,idea,layout}, total, verdict, summary }`，
  每维带 ≤60 字理由，必须引用画面或实测数字。
- **分数只做参考**：报告里机检和 VLM 分两栏，VLM 不参与任何 pass/fail。
- 没配凭证时 `status=skipped`，绝不拿启发式分数冒充 VLM。

判定口径：`<20 可发布不可沉淀`、`20–26 合格`、`≥27 值得投币`；任一维 ≤1 单独点名（归零规则）。

## 证据帧

两条来源，都保证「issue 指向的那一帧」：

1. **成片 mp4**：同一个 ffmpeg（Remotion compositor 自带）精确 seek 到 `timeMs`，输出 480px JPEG。
2. **Spec 工程**：`captureStillFromSpec()` 直接调渲染包的 `renderStill`
   （`pnpm --filter @video/render still -- --props … --shot … --frame …`），
   拿到的是 Remotion 渲出来的那一帧，而不是从成片再解一次。

证据帧预算默认 24 张/视频（error 优先），超出的 issue 保留定位但 `evidenceFrame` / `evidencePath` 为 `null`，
报告里能看到「检测到 N 处，列出 M 处」。

## 误报抽查

```bash
pnpm --filter @video/verify verify -- --input <dir> --out out/samples --audit 20
```

- 抽样是**确定性分层**：按规则分组、每组轮流取 1 条（error 优先），同一份 report 抽出来永远一样。
- 人工看完证据帧，把判定写进 `verdicts.json`：

```json
{ "002/shot-duration/01": { "verdict": "true-positive", "note": "2.17s 处确实只有 0.33s" } }
```

```bash
pnpm --filter @video/verify verify -- --input <dir> --out out/samples --audit 20 --audit-verdicts verdicts.json
```

- 误报率 = `false-positive / 已复核`，只算复核过的条目；目标 ≤15%（design 未写，来自本次验收要求）。
- 抽样按「规则 → 视频」轮流取，避免整张抽查表都落在同一支片子上；补证据帧只截缺图的那几条。
- 只改判定不重跑视频：`--from-report out/samples/report.json --audit 20 --audit-verdicts verdicts.json`
  （重算摘要 + 重新抽帧，几秒完成）。

## 输出

| 文件 | 内容 |
|------|------|
| `report.json` | `videos[].issues[]` 全量 issue + `checks[]`（8 条规则各自的实测值）+ `vlm` + `audit` |
| `SUMMARY.md` | 跑分表、规则命中、每条样本 top issue、VLM 六维表、抽查结果 |
| `AUDIT.md` | 误报抽查单：20 条 issue + 证据帧，给 PM/人工填 verdict |
| `audit.json` | 本次抽到的 issue 与人工判定（`unreviewed` / `true-positive` / `false-positive`） |
| `evidence/<id>/*.jpg` | 证据帧 |
| `vlm/<id>/f01–f09.jpg` | VLM 的输入（按时间均匀采样） |

## 接入 apps/agent（契约映射）

`verifyRun()` / `createVerifyRun()` 把本包的 Issue 映射成
`apps/agent/src/tools/verify.ts` 的 `VerifyIssue`；**不改 apps/agent**。

```ts
import { createVerifyRun } from "@video/verify";

const verify = createVerifyRun({ outDir: "out/agent" });
const { ok, issues, score } = await verify.run({ mp4, spec });
```

| @video/verify (`Issue`) | apps/agent (`VerifyIssue`) | 说明 |
|---|---|---|
| `rule` | `code` | 映射表见下，稳定错误码 |
| `severity` | `severity` | 同一组 `info`/`warn`/`error` |
| `timeMs` | `timeMs` | 整数毫秒 |
| `shotId` | `shotId` | 镜头 id |
| `evidenceFrame`（帧号 number） | `evidenceFrame` | 直接透传，不再做换算 |
| `evidencePath`（相对路径） | —（不进 agent） | web/API 从 `report.json` 原样透传，用于展示证据图 |
| `suggestion` | `suggestion` | 扩展字段（agent 可忽略） |
| `detail` | `message` | 机检实测事实，不含建议 |
| `id` | `id` | 全局唯一，重跑稳定 |
| `vlm.total` | `score` | 仅 VLM 六维总分；`skipped` 时为 `null`，不伪造 |

> `evidenceFrame` 是**帧号**（整数），由评审侧用 `timeMs × fps` 算出并写进 Issue；
> 证据图路径只在 `Issue.evidencePath` / `report.json` 里，不进 agent 契约，避免为一张图改契约。

| rule | code |
|---|---|
| `shot-duration` | `SHOT_DURATION` |
| `info-increment` | `INFO_INCREMENT` |
| `caption-overflow` | `CAPTION_OVERFLOW` |
| `black-frame-silence` | `BLACK_FRAME_SILENCE` |
| `loudness` | `LOUDNESS_LUFS` |
| `hook-first-frame` | `WEAK_HOOK` |
| `ending-freeze` | `ENDING_FREEZE` |
| `palette` | `PALETTE_SPRAWL` |
| `visual-anchor` | `VISUAL_ANCHOR` |
| `caption-duplication` | `CAPTION_DUPLICATION` |
| `archetype-repeat` | `ARCHETYPE_REPEAT` |
| `reveal-late` | `REVEAL_LATE` |
| `data-integrity` | `DATA_UNVERIFIED` |
| `overflow` | `TEXT_OVERFLOW` |
| `still-gate` | `STILL_GATE` |

契约测试 `test/agent-adapter.test.ts` 直接读 agent 的 `VerifyIssue` 定义，
校验必填字段与 severity 取值，不需要 ffmpeg。

## 依赖

M1 新增两个 **workspace 运行时依赖**（`dependencies`）：

| 依赖 | 用途 | 为什么标准库 / 复制不够 |
|---|---|---|
| `@video/spec` | `sampleToFrame()`、VideoSpec / Chapter / Scene 类型 | 时间只允许整数采样点；帧换算是 `/timing.ts` 的唯一实现，复制会违反「时间只有整数采样点」并漂移 |
| `@video/render` | `specToProps()`、`validateScene()`（含 `checkAnchor` / `fitText`） | 视觉锚点、槽位、文本溢出规则必须以渲染侧为唯一真相源；verify 再写一份就是第三份规则 |

> `@video/render` 目前只导出 `.ts` 源码、没有 `dist`。所以 typecheck 解析真实源码，
> build 时用 `types/render.d.ts` 这个**只含 API 声明**的 shim 隔离 rootDir；运行时仍然 import 真包。
> `pretest` / `prebuild` 会先 `pnpm --filter @video/spec build`，保证 `@video/render` 能解析到 `@video/spec/dist`。

标准库不够的两件事，都用仓库里已有的东西解决：

1. **解帧 / 量 LUFS / 截证据帧**需要 ffmpeg。机器上不装全局 ffmpeg（AGENTS.md 只保留 Remotion 一套），
   所以复用 `@remotion/compositor-*` 自带的 `ffmpeg.exe`（可用 `FFMPEG_PATH` / `FFPROBE_PATH` 覆盖）。
   注意：这个构建是**精简版**——没有 `fps` / `select` / `tile` 滤镜，也没有 rawvideo / s16le muxer。
   所以解码走 `image2pipe + rawvideo`、音频走 `wav`，采样在 Node 侧按「原生帧下标 % step」做。
2. **VLM 调用**用 Node 内置 `fetch`，不引 OpenAI SDK。

## 已知局限（都影响误报率，改之前先看这里）

- 采样 = 原生帧率的整数分频（30fps → 每 5 帧 1 个采样点，约 6/s），issue 时间精度 ±1 个采样点（≈167ms）。
- 「字幕遮挡主体」不做机检：底部字幕带无法区分字幕与人脸，硬判会把所有居中构图打成问题，交给 VLM「设计排版」。
- 同一色卡下的换镜靠结构差兜底；极快的闪白/闪黑可能多切 1–2 刀。
- 游戏 HUD / 台标偶尔会被当成字幕带：已用「字幕带出现 <10% 视为 HUD」「横贯整幅不算字幕」两条抑制，长视频仍可能残留。
- 信息增量认「声音落点」但听不懂语义：连续对白的片子靠音压起跳（4dB）兜底，
  对白很平、又没有切点的段落仍可能被报成空档——这是本包最容易误报的一条，置信度 0.62，建议人工复核。
- LUFS 与静音来自同一音轨；无音轨时直接报 error（没有音轨不能「合格」）。
- 精简版 ffmpeg 在 Windows 上偶发 `-22 Error muxing a packet`（管道写失败），整片解码会自动重试一次；复核窗口失败则保留原判。
