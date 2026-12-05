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
