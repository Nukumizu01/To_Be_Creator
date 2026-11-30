# ISSUE（跨目录请求，未直接修改）

按 AGENTS.md 铁律 5：以下改动在 `packages/render` 之外，只记录，不直接改。

---

## 1. 根 `README.md` 需要补 `@video/render` 依赖表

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

## 2. fixture 缺少真实音频（已定接口，待 fixtures 提供文件）

`packages/spec/fixtures/valid/*.json` 的 `measurement.asset` 只有
`id / sampleRate / durationSamples`，没有音频文件。

当前处理：demo 已不接受占位人声，必须用真实 wav；默认优先读
`packages/spec/fixtures/audio/demo-15s.wav`（A 的验收口径），不存在时才回退到
`packages/render/public/assets/voice-15s.wav` 临时样例，并在日志 / `summary.json`
标记 `finalAcceptance: false`。**请求地基 Agent** 按该路径提供 15s 真实 wav；
到位后重跑 demo，替换 README 的耗时 / LUFS / 帧一致性数据。

---

## 3. `theme.logo` / `audio.bgm` / 人声的 assetId → 路径解析（已定，归 infra）

渲染侧已定义 `AssetResolver = (assetId) => { src, file? }`，`specToProps()` 必须注入；
缺失 / 解析失败会抛 `AssetResolverError`，不会静默回退。**渲染层不实现存储**。
请基础设施 Agent 提供生产实现（对象存储 → public 路径 + ffmpeg 绝对路径）；
demo 只在 `cli/demo.ts` 内用本地映射，不写回 spec。

---

## 4. 根 `package.json` 可加一条渲染 demo 快捷命令

```json
"render:demo": "pnpm --filter @video/render demo -- --voice public/assets/voice-15s.wav"
```

属于根目录，未直接改。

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
