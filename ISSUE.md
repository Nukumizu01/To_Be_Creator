# ISSUE（跨目录变更申请）

> 规则：只改自己目录；跨目录改动先写 ISSUE.md。本文件由对齐 Agent 提出，等待对应 owner 处理。

## 1. 根 README 需要登记 `services/align`

**原因**：AGENTS.md 铁律 7「新增依赖必须写进 README，并说明为什么标准库不够」。
`services/align` 新增了 Python 3.11 sidecar（whisperx / torch CPU / soundfile / fastapi），
根 README 目前只有 Node 侧依赖表。

**建议改动**（owner 自行决定措辞）：

- `README.md` §2 目录树增加：

```
├─ services/
│  └─ align/                 # 对齐 Agent：整轨 wav + 已知文本 → 逐字采样点（WhisperX, CPU）
```

- `README.md` §6 依赖表增加：

```
| Python 3.11 + whisperx + torch(CPU) | services/align | 强制对齐需要 wav2vec2 声学模型与 CTC 对齐解码，标准库无法完成；独立 venv，模型缓存 D:\cache |
```

**影响面**：无代码耦合。`services/align` 只读 wav、输出 JSON；`packages/spec` 消费 `measurement.words[]`。

## 2. 文档口径确认（已按 design-v1.0 §6.2 执行）

`docs/GPT-SoVITS-时间戳与视频构建流程.md` §4.2 的示例写的是 `device="cpu"`，
`docs/design-v1.0.md` §6.2 的代码块写的是 `device="cuda"`，但同节文字明确
「**本机跑在 CPU**（`device="cpu"`）：8GB 显存要留给 GPT-SoVITS」。
本服务按 **CPU** 实现。两份文档的代码块可以统一为 `device="cpu"`（docs 只读，未改）。

## 3. `apps/agent` 缺 `AlignTool`，现有 TTS 契约接不上对齐

**现状**（main 同步后）：

- `apps/agent/src/tools/` 只有 `tts / render / verify / goodVido`，没有 align；
  `TtsSynthesizeResult` 只有 `assetId / sampleRate / durationSamples / clauses[]`，
  而 `clauses[]` 只有 `{ text, startSample, endSample, pauseSamples }`，**没有段 id，也没有 wav 路径**。
- `services/align` 的输入是「整轨 `wavPath` + `segments[{id,text,startSample,endSample}]`」，
  `id` 必须是 `s001` 形式（`packages/tts` 的 `concatSegments()` 已经产出 spec `Segment[]`，带 id 与采样点）。
- 因此 `Script → align` 之间还缺一层：split → synth → concat → **写 wav** → align。

**建议改动**（owner 决定）：

1. `apps/agent` 增加 `AlignTool`（HTTP `POST http://127.0.0.1:8787/align` 或 spawn `python -m align.cli`），
   payload 直接用 `concatSegments().segments` 的 `{id,text,startSample,endSample}`（**不需要 startMs/endMs**）。
2. 把 `partial: true` / `checks.segmentsComplete === false` 当失败：这份 `words` 不能写 spec。
3. `TtsSynthesizeResult.clauses[]` 补 `id`（或直接返回 `Segment[]`），并补整轨 wav 落盘路径/asset uri。
4. 图里按 `docs/design-v1.0.md` §8.1 补 `align` 节点；`service/align` 的 10 分钟音频预算约 1.5–2 分钟（CPU），
   HTTP 客户端超时不要低于 5 分钟。

**兼容性证据**：`services/align/out/align.90s.json`（真实音频 93.1s / 15 段 / 291 字）
经 `packages/spec` 的 `safeParseSpec` 校验通过（schema + 五条恒等式 0 issue，estimate 5 个）。

## 4. `packages/tts` 需要「PCM → wav」出口（或明确归属）

**原因**：`concatSegments()` 返回 `Int16Array pcm`，但 align 只读 wav 文件；
`packages/render/scripts/wav.ts` 有写 wav 的代码，但在渲染目录，align/TTS 不能跨目录复用。

**建议改动**：`packages/tts` 导出最小的 `writeWav(path, pcm, sampleRate)`（16-bit PCM 单声道即可），
或在 infra/assets 里统一提供；不要复制第三份 wav 头实现。
