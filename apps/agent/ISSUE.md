# ISSUE（apps/agent 对外请求）

> 规则：只改自己目录；跨目录改动先记录。以下请求未直接修改对应包。

## 1. `packages/tts` 暴露统一 `writeWav`

**现状**：`concatSegments()` 返回 `Int16Array pcm`，align 需要 wav 文件。
`packages/tts` 目前没有 wav 出口；Agent 在 `apps/agent/src/lib/wav.ts` 先放了最小 16-bit PCM mono 写入。

**请求**：在 `packages/tts`（或 `infra/assets`）导出 `writeWav(path, pcm, sampleRate)`，
Agent 改用统一实现，不保留第二份 wav 头。对应 c-align `ISSUE.md` §4。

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
