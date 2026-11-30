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

当前处理：demo 已不接受占位人声，必须用 `--voice <real-15s.wav>` 显式传入真实 wav；
占位音频只保留在单测里。**仍请求地基 Agent** 在 fixtures 里加一条 15s 真实 wav，
或在 fixture README 里给出 `assetId → 文件` 的约定，让 demo 可以零参数复现。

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
