# ISSUE（跨目录请求，未直接修改）

按 AGENTS.md 铁律 5：以下改动在 `packages/render` 之外，只记录，不直接改。

> 合并口径（integration/m1）：以渲染 Agent 的 **AssetResolver + M1 显式降级** 为准；
> 地基 Agent 的 fixture 音频说明并入本文 #2 / #3。

---

## 1. 根 `README.md` 需要补 `@video/render` 依赖表

**已处理**：根 README §7.3 增加 render 依赖表。

`packages/render` 新增了 Remotion / React / Noto Sans SC / zod 等依赖，
根 README 目前只有 `packages/spec` 的依赖条目。
建议根 README 增加一行指向 `packages/render/README.md §7`，
或在根表格补：

| 依赖 | 类型 | 为什么标准库不够 |
|---|---|---|
| `remotion` + `@remotion/*` | runtime | 逐帧 React → 视频的渲染基座 |
| `react` / `react-dom` | runtime | Remotion 组件模型 |
| `@fontsource/noto-sans-sc` | runtime | 字体随 bundle 打包，跨机器一致 |
| `zod` | runtime | props strict 校验 |
| `@video/spec` | dev | demo 适配器读 fixture / `sampleToFrame` |

---

## 2. fixture 缺少真实音频（已解决）

**已处理（地基 Agent）**：`packages/spec/fixtures/audio/` 增加
`demo-15s.wav` 与 `demo-bgm-15s.wav`（32k / mono / 16bit / 480000 样本），
并生成 `fixtures/assets.json`（sha256 → 相对路径）。

**demo 口径**：`pnpm --filter @video/render demo` 默认读
`packages/spec/fixtures/audio/demo-15s.wav`；需要换素材时用 `--voice <path>` 显式覆盖，
`summary.json` 记录 `voice.source` / `finalAcceptance`。没有真实 wav 时直接报错，
不再在 demo 里合成占位人声（占位音频只保留在单测与 BGM 铺底验证里）。

**集成确认（integration/m1）**：A 已合入；D 用同一份字节
（`sha256:2793f1f8…5824d1`，960044 bytes）复跑 15s 两版并更新 README 数据，
demo 默认命中并标记 `finalAcceptance: true`。

`packages/spec/fixtures/valid/*.json` 的 `measurement.asset` 只有
`id / sampleRate / durationSamples`，不内嵌音频。

---

## 3. `theme.logo` / `audio.bgm` / 人声的 assetId → 路径解析（已定，归 infra）

渲染侧已定义 `AssetResolver = (assetId) => { src, file? }`，`specToProps()` 必须注入；
缺失 / 解析失败会抛 `AssetResolverError`，不会静默回退。**渲染层不实现存储**。
请基础设施 Agent 提供生产实现（对象存储 → public 路径 + ffmpeg 绝对路径）；
demo 只在 `cli/demo.ts` 内用本地映射，不写回 spec。

**fixture 映射边界（地基 Agent）**：`packages/spec/fixtures/assets.json` 保持扁平
`sha256 → 相对路径`，只服务 fixture / demo，**不是** resolver 契约；
不加 `kind` / `sampleRate` / `samples`，未来要元数据另起 `assets.v2.json`。
demo 已改为直接读 spec fixtures 的 wav，不再用 `public/assets/*` 临时音频，也不写回 spec。
生产素材解析以 infra 的 `resolveAsset` 为准。

---

## 4. 根 `package.json` 渲染 demo 快捷命令（已处理）

**已处理**：根 `package.json` 已加：

```json
"render:demo": "pnpm --filter @video/render demo",
"eval": "pnpm --filter @video/eval eval"
```

默认走 A 的 fixture 音频；需要换素材：

```bash
pnpm render:demo -- --voice public/assets/voice-15s.wav
```

---

## 5. eval ISSUE #1（bundle publicDir）已解决

`ensureBundle()` 现在接收 `publicDir` 并把内容指纹纳入缓存键；
`runProject` / `renderShotFile` / `renderShotStill` 全程透传并校验 `render-bundle.json`。
评测可以把探针素材放在 `eval/out/**/public`，不必再写 bundle 缓存目录。

---

## 6. 给 G（前端预览）的对齐要求

M1 阶段 `data-viz` / `code-demo` 尚未实现。预览与出片必须调用同一个
`@video/render` 导出：

```ts
applyM1DemoSubstitution(spec)
// => { mode: "M1_DEMO_ONLY", spec, substitutions: [{ marker: "M1_RECIPE_SUBSTITUTED", shotId, ... }] }
```

- G 不要自己写 recipe 映射；否则预览与成片会不一致。
- D 的 `specToProps` 默认继续抛 `RECIPE_NOT_IMPLEMENTED`，只有 demo 显式调用该函数。
- M2 实现两套模板后，D 删除 `src/m1-demo.ts` 与 `scripts/m1-fixture.ts`，G 同步移除调用。

**集成状态（integration/m1）**：已解决。G 删除自写映射，改从
`@video/render/m1-demo` 导入 `m1RenderRecipe`；D 将该纯函数作为唯一映射表
（`data-viz → keyword`，`code-demo → talking-card`）。跨端逐镜头校验通过。

---

## 7. 视觉 DSL v0.1 跨目录请求（2026-12-04，待评审）

设计草案：`packages/render/docs/visual-dsl-v0.1.md`。
目标：镜头从「标题 + bullets」升级为「版式 + 图层 + 运动预设 + 转场」，
模型只写语义与词锚点，帧仍由代码派生。以下改动在 `packages/render` 之外，
按铁律 5 只记录、不直接改。

### 7.1 地基 Agent：`packages/spec` 增加可选 `shots[].scene`

- `ShotSchema` 增 `scene?: SceneSchema`（`strictObject`，枚举，图层 1–12）。
- `schemaVersion` 建议 `0.4.0`；旧 Spec（无 scene）保持合法，走 legacy 路径。
- `migrate.ts` 增加 `0.3.x → 0.4.0` 恒等迁移。
- `scripts/build-schema.ts` 重新生成 JSON Schema。
- fixtures：+1 个含 scene 的 valid；+2 个 invalid（必有槽位缺失、`atWord` 越界）。
- 五条恒等式不变；scene 不参与时间计算。

### 7.2 Agent Agent：shots 输出 `scene`

- `ShotDraftSchema` 增可选 `scene`；prompt 增「版式 / 运动 / 转场」三份目录。
- 新增 `finalizeScene`：补 id/z/role、clamp `atWord`、槽位校验、图层/文本上限。
- 预算新增 `maxLayersPerShot = 12`、`maxSceneChars = 4000`；`maxShots/maxLlmCalls` 不变。
- `fix` 白名单可含 `scene.*`，但仍禁止写帧、毫秒、`atWord` 以外的任何时间字段。
- 非法 scene 不静默转旧版式；`scene` 缺失才走 legacy。

### 7.3 评审 Agent：新增动效检查

- 连续 > 2s 无像素变化（采样）→ Issue。
- 文本溢出 / 最小字号仍放不下 → Issue（与 `verify:overflow` 同口径）。
- 同一章相同 archetype 连续 > 3 次 → 版式单一 Issue。
- 切点节奏：镜头 0.8–8s（口播 12s）、信息增量 1.5–3s。
- Issue 增加可选 `layerId`。

### 7.4 前端 Agent：预览必须与出片同引擎

- 预览用同一个 `SceneRenderer`；不要自写版式映射。
- 转场预览按 bridge 计划播放，不能用 CSS transition 模拟（会与出片不一致）。
- M1 的 `applyM1DemoSubstitution` 继续保留，P1 完成后两端一起删。

### 7.5 文档 owner：合并进总设计

`docs/` 当前只读，本设计未直接改。建议评审通过后：

- `docs/design-v1.0.md` §9 增加「视觉 DSL / 场景图」小节并链接本文；
- §13 把 `theme.motion` 从 `string` 改为对象（preset + intensity + texture）；
- `docs/spec-contract-v0.2.md` 重写为 v0.4 时纳入 `SceneSchema`。

### 7.6 视觉模块化 v0.2 原型已落地（2026-12-04）

设计：`packages/render/docs/visual-modules-v0.2.md`。

**已在 `packages/render` 内完成（不改外部契约）：**

- `src/kit/`：Scene 类型 + zod、12 运动、4 版式 × 2 画幅槽位、注册表 / 校验 / Skill 生成、
  text / shape / icon / chart / image 图层、4 背景母题、入镜转场；
- `src/kit/demo.ts`：4 镜演示（金句 / 数字 / 对比 / 清单）；
- `cli/kit.ts`：`list / describe / validate / skill / stills / video / caption`（支持 `--film` / `--highlight`）；
- `ShotProps.scene?` 与 `ShotScene` 分支：旧 recipe 路径不变；
- 32s / 8 镜预期效果样片（`--film`）+ 全量 55 项测试。

**验收命令：**

```bash
pnpm --filter @video/render typecheck
pnpm --filter @video/render test
pnpm --filter @video/render kit -- validate
pnpm --filter @video/render kit -- stills
pnpm --filter @video/render kit -- video
```

**仍需外部 owner 处理（优先级从高到低）：**

1. `packages/spec`：`shots[].scene`（0.4.0）+ `atWord → atFrame` 由 `resolve` 派生；
2. `apps/agent`：`ShotDraftSchema.scene`、`finalizeScene`、shots prompt 加载 `kit -- skill` 产物；
3. `packages/verify`：连续无像素变化 / 同 archetype 连续 / 溢出；
4. `apps/web`：预览复用 `SceneRenderer`，不要自写版式映射；
5. `docs/`：把 `visual-modules-v0.2.md` 合并进总设计 §9 / §13。

### 7.7 字幕高亮粒度（2026-12-04）

`packages/render` 已实现 `theme.caption.highlight`：

```ts
highlight?: "char" | "phrase" | "line" | "none"; // 缺省 char，旧行为不变
```

- `char`：逐字（旧默认）；`phrase`：标点 / 最多 4 字一组；`line`：整行；`none`：不高亮；
- 分组只发生在显示层（`src/text/highlight.ts`），**不改** `measurement.words[]`；
- kit 样片默认 `phrase`；`kit -- caption` 出四模式同帧对比；
- `specToProps` 已做 0.4 前向兼容读取，但 `@video/spec` 的 strict schema 还需要正式加字段：
  `theme.caption.highlight`（建议随 scene 一起进 0.4.0）；
- `docs/design-v1.0.md` §13 的品牌套件表可加一行「字幕高亮粒度」。

---

## 8. M1 渲染交付与跨目录请求（2026-12-05）

渲染侧已完成：6 个 M1 block、`shots[].scene → 物理 props` 适配、视觉锚点几何校验、
`kit -- storyboard`（每镜 3 still + manifest）、`kit -- video` 出片门。
以下改动不在 `packages/render`，按铁律 5 只记录。

### 8.1 地基 Agent（packages/spec）

- 已合入 0.4.0 SceneSchema；渲染侧已改为**唯一 schema 来源**，本地不再复制字段表。
- 请求：`SceneSchema` 的 `MotionSchema` 保持“只有 atWord、没有 atFrame/ms”的约束；
  若未来加 `exitAtWord`，需同步通知渲染/评审。
- 请求：fixtures 里的 scene 例子最好都满足视觉锚点（当前 `spec-scene-60s.json` 的
  split/list 样例只有细线/文字，`kit -- validate` 会判空镜；不影响 spec schema）。

### 8.2 Agent Agent（apps/agent）

- 请求：M1 只允许注册 6 个 block：`hero-statement / stat-slam / split-compare /
  list-reveal / data-chart / title-card`；`process / diagram / image-focus / quote`
  在 M2 前不要生成（渲染侧会 `SCENE_BLOCK_NOT_IMPLEMENTED`）。
- 请求：`scenePlan` 输出 `shot.scene` 时直接使用 `@video/spec` 的 Scene 字段；
  不要写 `atFrame / startFrame / durationInFrames / ms / samples / assetId`。
- 请求：block 目录 / 槽位 / anchorSlots / 推荐运动以 `kit -- skill` 的产物为准，
  不要手写第二份清单。
- 请求：`render.storyboard` / `render.video` 的 Gate 以 `storyboard.json` 为准：
  `pass === true` + `propsHash` 一致 + 每镜 3 still 都存在。

### 8.3 评审 Agent（packages/verify）

- 可直接复用 `@video/render` 的导出，避免第三份规则：
  - `validateScene(scene, { durationInFrames, words })`：schema/slots/overflow/anchor；
  - `checkAnchor(scene)`：single / chart / image / group / 纯文字；
  - `verifyStoryboard(manifest, props, { fileExists })`：出片门检查。
- 请求：Issue 的 `rule` 与渲染侧 code 对齐：`SCENE_TEXT_ONLY` / `SCENE_NO_ANCHOR` /
  `SCENE_TEXT_OVERFLOW` / `SCENE_BLOCK_NOT_IMPLEMENTED`；路径定位到 `scene.layers[i]`。
- 请求：M1 只校 9:16 × 1080p；16:9 的 golden 放 M2。

### 8.4 前端 Agent（apps/web）

- 请求：预览必须复用 `SceneRenderer` + 同一份物理 props（`ShotProps.scene`，
  `motion.atFrame`，`image.src`），不要自己写 block 映射或 CSS 动画。
- 请求：不要自己把 Spec Scene 的 `atWord` 换成帧；只调用 `@video/render` 的
  `specToProps()` / `sceneToProps()`。
- 请求：显示 storyboard 时读取 `out/kit/storyboard/storyboard.json` 的
  `anchorPct / anchorPath / errors / pass`，不要另算一套。

### 8.5 文档 owner（docs/）

- 已在 `packages/render/README.md` 记录 M1 6 block、锚点阈值、storyboard manifest schema；
  建议 `docs/design-v1.0.md` §9.5 补一句：出片门以 `storyboard.json` 为准。

---

## 9. 渲染中止 / 超时（2026-12-06）

`packages/render` 已给 `renderShotStill / renderShotFile / renderChapter / runProject` 加
`AbortSignal`，CLI 支持 `--timeout-ms` / `--timeout`（秒）。以下跨目录要求只记录，不直接改。

### 9.1 Agent Agent（apps/agent）

- 请求：`render.storyboard` / `render.video` 工具入参增加可选 `timeoutMs`，并转换成
  `AbortSignal.timeout(timeoutMs)` 传给 `@video/render`；不要只返回 TIMEOUT 而不传 signal。
- 请求：工具结果区分 `ABORTED` / `TIMEOUT`，不要混进普通 `INTERNAL`；中止后不要复用
  半成品 manifest，也不要自行写 `pass=true`。
- 请求：Agent 预算里的 `maxWallTimeMin` 与工具超时要一致，避免外层先超时、内层继续写产物。

### 9.2 评审 Agent（packages/verify）

- 请求：`verify.stills` / `render.video` 的 Gate 读取 `RenderAbortError.toJSON()` 的
  `code / stage / shotId / output`，按 `ABORTED`（用户取消）与 `TIMEOUT`（预算/超时）分别记录。
- 请求：storyboard manifest 不存在或 `pass !== true` 时不得放行渲染，不能因为旧 manifest
  仍在就继续。

### 9.3 前端 Agent（apps/web）

- 请求：预览 / 导出请求取消时把浏览器 `AbortSignal` 透传到服务端渲染工具；不要只关 UI。
- 请求：显示中止原因时使用结构化 `ABORTED` / `TIMEOUT`，不要展示“未知错误”。

### 9.4 文档 owner（docs/）

- 建议在 `docs/agent-runtime-v1.0.md` 的工具契约里补：`render.storyboard` /
  `render.video` 支持 `timeoutMs` 与 AbortSignal，超时后不得产生可被下次复用的 manifest。
