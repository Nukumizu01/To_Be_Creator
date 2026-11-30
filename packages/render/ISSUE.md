# ISSUE（跨目录请求，未直接修改）

按 AGENTS.md 铁律 5：以下改动在 `packages/render` 之外，只记录，不直接改。

---

> 状态（2026-11-30，地基 Agent 清账）：#1 / #2 / #4 已处理，#3 仍归 infra。
> 为满足验收，`cli/demo.ts` 已改为读取 `packages/spec/fixtures/assets.json` 的真实 wav；
> 这是经协调的跨目录改动，render 侧只需 review，不需要再改回合成音频。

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

## 2. fixture 缺少真实音频

**已处理**：`packages/spec/fixtures/audio/` 增加 `demo-15s.wav` 与
`demo-bgm-15s.wav`（32k / mono / 16bit / 480000 样本），并生成
`fixtures/assets.json`（sha256 → 相对路径）。`cli/demo.ts` 已改为读这两条
fixture 并通过 `file` 传给 renderer，不再合成占位音频。

`packages/spec/fixtures/valid/*.json` 的 `measurement.asset` 只有
`id / sampleRate / durationSamples`，没有音频文件。渲染 demo 需要一条
与词流同步的 wav 才能验证 mux / ducking / loudnorm。

当前处理：`packages/render/scripts/wav.ts` 用纯 Node 合成占位人声 + 占位 BGM，
不参与生产。**请求地基 Agent** 在 fixtures 里加一条 15s 的真实/占位 wav
（或提供 `assetId → 文件路径` 的解析约定），这样 demo 可以完全不合成音频。

---

## 3. `theme.logo` / `audio.bgm` 的 assetId → 路径解析归属未定

Spec 里是内容寻址 `sha256:...`，渲染 props 需要可读路径。
目前 `specToProps()` 要求调用方传入 `{ src, file }`（Renderer 侧已解析）。
**请求基础设施 Agent** 明确：

- `packages/render` 是否允许持有 `assets/` 的路径解析；
- 还是由 `infra/` 提供 `resolveAsset(assetId) → { publicPath, absolutePath }`。

**当前决策（2026-11-30）**：`fixtures/assets.json` 保持扁平
`sha256 → 相对路径`，只服务 fixture/demo，**不是** resolver 契约；不加
`kind` / `sampleRate` / `samples`，未来要元数据另起 `assets.v2.json`。
生产素材解析以 infra 的 `resolveAsset` 为准。demo 已改为直接读 spec
fixtures 的 wav，不再用 `public/assets/*` 临时音频，也不写回 spec。

---

## 4. 根 `package.json` 可加一条渲染 demo 快捷命令

**已处理**：根 `package.json` 已加：

```json
"render:demo": "pnpm --filter @video/render demo",
"eval": "pnpm --filter @video/eval eval"
```

用法：`pnpm render:demo -- --seconds 2`。
