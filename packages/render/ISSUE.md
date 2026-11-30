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

**集成状态（integration/m1）**：G 当前在 `apps/web/src/lib/recipe.ts` 自写了一份映射，
且 `code-demo` 落点为 `keyword`（D 为 `talking-card`），与本条要求不一致。
已在根 `ISSUE.md` §I-1 记录，待 D/G owner 决策；集成不改业务代码。
