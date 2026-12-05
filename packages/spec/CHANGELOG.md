# @video/spec CHANGELOG

## 0.4.0 — 2026-12-05

对应 `docs/design-v1.0.md` v1.5 §5 / §9：镜头从「标题 + bullets」升级为 **Beat → Shot → Scene**。

### 模型

- `Shot` 新增可选 `scene`（`SceneSchema`）：`archetype`（10 个 block）、1–12 个图层（text / shape / icon / chart / image）、`camera` / `transitionIn` / `backdrop` / `label` / `ghost`。
- `scene` 内唯一时间锚点是 `atWord`（章内绝对词下标）；`atFrame` / `startFrame` / `durationInFrames` / `startMs` / `endMs` / `startSample` / `endSample` 一律被 strict schema 拒绝。
- `Shot` 新增 4 个可选生成元数据：`intent` / `beatType`（8 类 beat）/ `visualClaim` / `textRole`；渲染器忽略，verify / trace / 预览使用。
- 旧 Spec 无 `scene` 仍然合法，走 legacy recipe。

### 校验

- 新增 `SCENE_TEXT_ONLY`：scene 至少 1 个非文字层（纯文字 0 容忍）。
- 新增 `SCENE_ATWORD_OUT_OF_RANGE`：`motion.atWord` / `motion.emphasis.atWord` 必须落在本镜 `[fromWord, toWord]`。
- 面积 ≥6% 的合格视觉锚点不在 Spec 内计算，由 Agent / Render / Verify 执行。
- 五条恒等式完全不变；scene 不参与任何帧计算。

### 迁移与导出

- `SCHEMA_VERSION = 0.4.0`；`migrateSpec` 对 0.3.x 做恒等迁移（只改 `schemaVersion`）。
- 0.2.x 的 `scene.tts` 模型仍显式拒绝（`MIGRATION_NOT_IMPLEMENTED`）。
- JSON Schema 增加 `x-scene` 扩展（archetypes / layerKinds / forbiddenFields / timeAnchor）。
- fixtures：新增 `valid/spec-scene-60s.json`（覆盖 M1 6 个 block）；新增 3 个 scene 坏样本（text-only / atWord 越界 / 未知 archetype）。

## 0.3.0 — 2026-11-29

首个可执行版本。对应 `docs/design-v1.0.md` v1.4 §5，取代 `docs/spec-contract-v0.2.md` 的
`scene.tts` 模型（每镜自带音频）。

### 模型

- `VideoSpec = { schemaVersion, id, revision, status, size, theme, audio, chapters[] }`
- `Chapter = { id, title, script, voice, measurement, shots[] }`：一章一条整轨音频
- `Segment`：`startSample / endSample / pauseSamples` 为整数采样点，段间用停顿账本连接
- `Word`：`t / segId / startSample / endSample / score? / estimated?`
- `Shot`：编排层 `fromWord / toWord`，投影层 `startFrame / durationInFrames`（由代码派生）
- `Theme / AudioPolicy / Asset / AudioAsset / Size` 按 design §5 / §12–§14 落地

### 入口

- `parseSpec` / `safeParseSpec`：结构（zod）→ 五条恒等式 → 校验器，全量收集错误
- 错误 `SpecIssue`：`code / message / jsonPath / identity? / expected? / actual?`
- `validateSpec` / `summarizeSpec`
- `resolveChapterShots`：锚点 → 帧（唯一派生实现）

### 五条恒等式

1. `Σ(段样本 + 停顿样本) == 整轨样本`（段间无缝、末段停顿 0）
2. `words` 单调不重叠、首字从 0、末字到结尾
3. `Σ 镜头帧 == round(整轨样本 × fps / sampleRate)`，按章闭合
4. 相邻镜头 `endFrame == next.startFrame`，首镜从 0
5. `startFrame == round(words[fromWord].startSample × fps / sampleRate)`

额外校验：镜头 0.8–8s（`talking-card` 12s）、cue 越界/乱序、词重叠、章节覆盖完整、
段 ≤32 字、`pauseSamples` 一致、画幅 9:16/16:9/1:1、成片 15–600s、章/段/镜预算。

### 其它

- `SpecPatch` 白名单 + `applyPatch`（原子、重算帧号、结果必须过 `parseSpec`）
- `canonicalJson` + `contentHash`（`sha256:<hex>`，键序无关）
- `migrateSpec`：v0.3 直通；v0.2 → v0.3 为显式占位（`MIGRATION_NOT_IMPLEMENTED`）
- `z.toJSONSchema` 导出到 `dist/spec.schema.json`，附 `x-invariants` / `x-limits`

### 已知取舍

- `status` 只接受 `timed` / `rendered`：v0.3 spec 是可渲染契约，未配音的草稿不是 spec。
- 不必要的字段一律拒绝（`strictObject`）：契约变更必须显式升 `schemaVersion`。
- `chapters[*].script.*` 与 `voice` 不可 patch：改台词/换音色必须重跑 synth + align。
