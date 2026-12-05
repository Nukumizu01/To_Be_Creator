# ISSUE（apps/agent 对外请求）

> 规则：只改自己目录；跨目录改动先记录。以下请求未直接修改对应包。

## 1. `packages/tts` 统一 WAV 出口（决策已确认 A）

**决策**：`packages/tts` 导出：

- `encodeWav(pcm, sampleRate): Uint8Array`：纯函数，不碰 Node fs；
- `writeWav(path, pcm, sampleRate)`：Node 薄封装，内部调用 `encodeWav`。

`infra` 不碰 WAV。对应 c-align `ISSUE.md` §4。

**现状**：`packages/tts` 还没有这两个导出；Agent 在
`apps/agent/src/lib/wav.ts` 临时放了最小 16-bit PCM mono 写入。
**待 B 线落地后**：Agent 删除 `lib/wav.ts`，`concat` 改为从 `@video/tts` 导入 `writeWav`。
本 ISSUE 记录决策，不直接修改 `packages/tts`。

## 2. `services/align` HTTP 客户端超时

`AlignTool` 当前只有接口 + fake。真实 HTTP 实现按 c-align `ISSUE.md` §3：

- `POST http://127.0.0.1:8787/align`
- payload：`{ wavPath, segments: [{ id, text, startSample, endSample }] }`
- 10 分钟音频预算约 1.5–2 分钟；HTTP 超时不得低于 5 分钟。
- `partial=true` 或 `checks.segmentsComplete=false` 必须整体失败，不能把半份 words 写 spec。

## 3. TTS 契约已按 C 线 ISSUE 调整

`apps/agent/src/tools/tts.ts` 的 `TtsSynthesizeResult.segments[]` 现在包含：

```ts
{ id, text, pauseKind, wavPath, samples: Int16Array }
```

并保留顶层 `wavPath` / `assetId` / `sampleRate` / `durationSamples`。
真实 TTS 实现需要按段返回 `id + wavPath + PCM`（或等价可读 wav），否则 concat 无法写账本。

## 4. 整轨归属（决策已确认 A）

TTS 只返回段级 PCM / wav。以下全部归 `concat`：

- 停顿表；
- 整轨采样点账本；
- 整轨 wav；
- 恒等式 1 复核。

TTS 不得返回整轨 wav 或自己拼停顿表。

## 5. `@video/render` 构建期类型

`@video/render` 当前只导出 `.ts` 源码，没有 `dist`，也没有像 `@video/verify/types/render.d.ts`
那样的公开类型入口。apps/agent 在 `types/render.d.ts` 维护构建期 shim：

- `typecheck` 仍解析真实源码，保证 API 不漂移；
- `tsc -p tsconfig.build.json` 用 shim，避免 TS2835 / TS6059。

**请求（render owner）**：后续若给 `@video/render` 增加 `dist` 或 `types` 入口，apps/agent
删除这份 shim，改为正常 workspace 类型解析。本 ISSUE 不修改 `packages/render`。

## 6. `verify.stills` 真实依赖

`apps/agent` 的 `verify.stills` 已接 `@video/verify` 的 `verifyStills`，并传
`expectedPropsHash` / `shots`。真实 storyboard 需要 `AssetResolver` 与 `publicDir`：

- `DirectorPorts.storyboardRender = { assets, publicDir }`；
- 缺失时 `render.storyboard` 明确失败，不伪造 still。

**请求（render / infra）**：在应用装配层提供统一的 `assetId → { src, file? }` resolver 与
Remotion `publicDir`。本 ISSUE 不修改 `packages/render`。

## 7. M1 E2E 实测：fixture 与 render block manifest 契约漂移（已解决）

**决策（2026-12-06）**：A —— Spec owner 重生成 fixture，E2E 删除兼容修复。

`packages/spec/fixtures/valid/spec-scene-60s.json` 之前通过 `parseSpec`，但不满足
`packages/render` 的 `validateScene`。现已修改 `packages/spec/scripts/gen-fixtures.ts`
并重新生成：

| 原现象 | 修复 |
|---|---|
| list-reveal 缺 `num1/num2/num3` | 生成器补齐编号圆点 + rail |
| stat-slam 只有 <6% 角标 icon | 增加 ≥6% ring 锚点 |
| split-compare 只有细线 + 小 icon | 增加 leftPanel / rightPanel 面 |
| list-reveal 只有 line/icon | 编号圆点 + ≥6% rail 背板 |
| data-chart 无「来源：」文本 | 增加 source 文本层 |
| hero 锚点晚于镜头 20% | 锚点 `atWord` 提前到镜头开始 |

**验证**：`pnpm --filter @video/spec test` 100/100；raw storyboard `pass=true`，
verify.stills `0 error / 0 warn`。`apps/agent/scripts/m1-e2e.ts` 已删除
`applyFixtureCompat` / `compatibilityCheck` / `raw-preflight.json` / `fixtureCompat`：
raw storyboard 不通过就直接失败。

**剩余建议（render owner）**：让 render 侧 golden 覆盖 `validateScene`，避免 spec
fixture 与 block manifest 再次漂移。本 ISSUE 不修改 `packages/render`。

## 8. `render.storyboard` 超时与中止

实测 21 镜 × 3 still（1080×1920）约 90s（bundle 命中缓存）；冷 bundle 首轮约 7 分钟。
原工具超时 `soft 120s / hard 300s` 会在 5 分钟返回 `TIMEOUT`，但底层 Remotion 渲染
**不会中止**，仍继续写 still/manifest，造成“工具已失败、产物却出现”的脏状态。

`apps/agent` 侧已把 timeout 调到 `soft 900s / hard 1200s`（`render.video` 调到
`soft 900s / hard 1800s`）。**请求 render / runtime owner**：

1. 工具超时必须把 `AbortSignal` 传到 Remotion，或至少取消后续循环；
2. `render.storyboard` 的 still 渲染应复用 composition，避免每张 still 重新
   `selectComposition`（当前是主要耗时）；
3. 文档 §2.2 的 120s 阈值需要按 M1 实测校准。

## 9. `render.video` 的 `scale` 目前不生效

`render.video` 入参 `scale` 只写进 `RenderManifest`，`runProject` 仍按 `props.size`
原尺寸渲染。E2E 用 `scale=1` 不影响结果；若后续要预览分辨率，需要在 compute 工具里
真正缩放 props 或传 render scale。本 ISSUE 只记录，不直接改工具语义。
