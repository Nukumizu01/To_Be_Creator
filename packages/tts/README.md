# @video/tts

TTS 的**确定性核心**：切句、停顿表、int16 拼接记账、拖音裁剪、缓存键。

不联网、不调 GPT-SoVITS、不做对齐、不写 Spec。输入是文本与已合成好的 PCM，输出是可直接落进 `spec.Segment` 的账本与缓存键。

## 命令

```bash
pnpm --filter @video/tts test
pnpm --filter @video/tts typecheck
```

## 1. 切句（`splitter.ts`）

```ts
import { splitText, assertLosslessSplit } from "@video/tts";

const segments = splitText("他说：「走。」然后呢……再说。");
assertLosslessSplit("他说：「走。」然后呢……再说。", segments);
// [
//   { text: "他说：「走。」", pauseKind: "。", pauseAfterMs: 600 },
//   { text: "然后呢……再说。", pauseKind: "。", pauseAfterMs: 0 },
// ]
```

规则：

- 在 `。！？；：，、` 后断句，标点保留在段尾；
- 连续标点、右引号/右括号（`」』”’）】》` 等）归同一个断点；
- 句首标点不单独成段，挂到后一个朗读段；
- 朗读字（去掉标点/空白）超过 32 个，在第 32 个字后强制断；紧跟的标点仍归前段；
- 最后一段 `pauseAfterMs = 0`，`pauseKind` 保留；
- **无损**：`segments.map(s => s.text).join("") === 原文`。

输出类型是 `Pick<Segment, "text" | "pauseKind" | "pauseAfterMs">`，不新增字段。

## 2. 停顿表（`pause-table.ts`）

| 标点 | 静音 |
| --- | --- |
| 。 ！ | 600 ms |
| ？ | 450 ms |
| ； | 350 ms |
| ： | 200 ms |
| ， | 180 ms |
| 、 | 150 ms |
| none（32 字强制断） | 0 ms |

`PAUSE_TABLE_VERSION = "pause-table.v1"`；`pauseTableFingerprint()` 对表内容做内容哈希。`chapterKey` 同时包含版本与指纹，所以**改表即缓存失效**。

## 3. 拼接（`concat.ts`）

```ts
import { concatSegments } from "@video/tts";

const { segments, durationSamples, pcm } = concatSegments(
  [{ text: "你好。", pauseKind: "。", samples: int16 }],
  { sampleRate: 32_000 },
);
```

- `startSample` / `endSample` / `pauseSamples` 全部整数累加；
- `pauseSamples = roundDiv(pauseAfterMs × sampleRate, 1000)`；
- 最后一段 `pauseSamples = 0`；
- 恒等式：`Σ (end - start + pause) === durationSamples === pcm.length`，误差 0；
- 段 id 自动生成 `s001…`，单章 ≤ 400 段。

## 4. 裁剪（`trim.ts`）

```ts
import { trimSilence } from "@video/tts";

const { samples, headTrimmedSamples, tailTrimmedSamples } = trimSilence(pcm, 32_000, {
  minSilenceMs: 100,   // 默认：短于 100ms 不裁
  maxHeadTrimMs: 300,  // 默认：句首最多 300ms
  maxTailTrimMs: 300,  // 默认：句尾最多 300ms
  padMs: 10,           // 默认：保留 10ms 保护垫
});
```

用整数能量（帧内平均绝对值）找第一/最后一个有效样本，不用 VAD 模型、不引入音频库。**永远返回新数组，输入不改**。

## 5. 缓存键（`cache.ts`）

```ts
import { assetKey, chapterKey, segmentKey } from "@video/tts";

segmentKey({ text, voiceVersion, params, trimPolicy }); // text + 音色 + 参数 + 裁剪
chapterKey([segmentKey1, segmentKey2]);                // 段键 + 停顿表版本 + 表指纹
assetKey(pcm, { sampleRate: 32_000 });                 // PCM 内容哈希
```

全部返回 `sha256:<64 hex>`（与 `spec.AssetId` 同格式）。`assetKey` 显式按 little-endian 写字节，不依赖宿主机 TypedArray 内存布局。

## 依赖（AGENTS.md 铁律 7）

只新增 workspace 依赖 `@video/spec`（类型与 `roundDiv` / `contentHash` / `spokenText` 的唯一来源），没有任何第三方音频库：

| 能力 | 实现 | 为什么标准库够用 |
| --- | --- | --- |
| PCM 容器 | `Int16Array` | 拼接/裁剪只做整数搬运，不需要解码器 |
| 能量检测 | 手写帧内平均绝对值 | 句首尾静音检测不需要 VAD 模型 |
| 哈希 | `node:crypto` | SHA-256 是内建能力 |
| 测试 | `node:test` + `tsx` | 与 `@video/spec` 同一套测试栈 |
