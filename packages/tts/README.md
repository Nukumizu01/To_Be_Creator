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

- **只在句末 `。！？` 断句**；句内 `，、：；` 留在段内，交给模型做句内停顿/重音；
- 连续标点、右引号/右括号（`」』”’）】》` 等）归同一个断点；
- 句首标点不单独成段，挂到后一个朗读段；
- 只有朗读字（去掉标点/空白）超过 32 才切：
  1. 优先在句内标点处**软切**，软切段 `pauseAfterMs = 0`（模型已经停过，外部不再加静音）；
  2. 没有可用标点才在第 32 个字后硬切（`pauseAfterMs = 0`）；
- 软切段在拼接时**不裁尾**（`isSoftSplit()`），保留模型自带的句内停顿；
- 软切接缝保证**总静音 ≥200ms**：先量前段尾静音 + 后段头静音，只补差额
  （`SOFT_SPLIT_MIN_PAUSE_MS`），模型已经停够就不重复加；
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

const { samples, headTrimmedSamples, tailTrimmedSamples,
        internalPausesCompressed, internalSamplesRemoved } = trimSilence(pcm, 32_000, {
  minSilenceMs: 100,        // 默认：短于 100ms 不裁
  maxHeadTrimMs: 300,       // 默认：句首最多 300ms
  maxTailTrimMs: 300,       // 默认：句尾最多 300ms
  padMs: 10,                // 默认：保留 10ms 保护垫
  maxInternalPauseMs: 300,  // 默认：句内长静音压到 300ms（0 = 关闭）
  minInternalPauseMs: 350,  // 默认：短于 350ms 不动
});
```

用整数能量（帧内平均绝对值）找第一/最后一个有效样本，不用 VAD 模型、不引入音频库。**永远返回新数组，输入不改**。

句内压缩只动内部静音：从中间删样本、保留两端衰减/起音；`……` / `——` 的段落由 pipeline 自动放宽到 600ms。恒等式：

```
headTrimmedSamples + samples.length + tailTrimmedSamples + internalSamplesRemoved === input.length
```

看一条音频的静音分布（调 `maxInternalPauseMs` 用）：

```bash
pnpm --filter @video/tts pause:report D:\cache\vibe-video\tts\chapters\...\xxx.wav
```

`measureResidualSilence()` 量已裁剪 PCM 的首尾残余静音；软切接缝用它算「还差多少才到 200ms」。

## 5. 缓存键（`cache.ts`）

```ts
import { assetKey, chapterKey, segmentKey } from "@video/tts";

segmentKey({ text, voiceVersion, params, trimPolicy }); // text + 音色 + 参数 + 裁剪
chapterKey([segmentKey1, segmentKey2]);                // 段键 + 停顿表版本 + 表指纹
assetKey(pcm, { sampleRate: 32_000 });                 // PCM 内容哈希
```

全部返回 `sha256:<64 hex>`（与 `spec.AssetId` 同格式）。`assetKey` 显式按 little-endian 写字节，不依赖宿主机 TypedArray 内存布局。

## 6. Runtime 子层（`src/runtime/`）

确定性核心之外，新增一层**只负责真实硬件**的代码：HTTP 适配、重试、wav、一条 chapter 的合成。
核心文件（splitter / pause-table / concat / trim / cache）仍然不联网、不读 D 盘。

### 6.1 GPT-SoVITS 端点（按 `api_v2.py` 实现）

| 项 | 值 |
| --- | --- |
| 端点 | `POST http://127.0.0.1:9880/tts` |
| Body | api_v2 `TTS_Request`（snake_case） |
| 返回 | `audio/wav`（单声道 16-bit PCM，32kHz） |
| 失败 | 400 + `{"message":"tts failed","Exception":"…"}` |
| 固定参数 | `text_split_method=cut0`、`fragment_interval=0`、`batch_size=1`、`media_type=wav`、`streaming_mode=0` |
| 默认采样参数 | `repetition_penalty=1.35`、`temperature=1`、`top_k=15`、`top_p=1`、`speed_factor=1`、`seed=20261129` |
| engineBuild | `20250604-nvidia50`（本机实际构建，不写成上游的 20250606） |

**1 fragment 断言**：`parseWav()` 只接受“RIFF 长度与文件长度完全一致、只有一个 data chunk、
dataSize > 0”的 WAV。api_v2 的流式模式会先写 `dataSize=0` 的头再追加多段，正好被拒绝，
报 `GSV_FRAGMENT_MISMATCH`，不会把多 fragment 音频当一段收下。

### 6.2 四级重试

| 级 | 名称 | 变化 |
| --- | --- | --- |
| 0 | `base` | 原参（penalty 1.35 / temperature 1） |
| 1 | `penalty-temperature` | penalty 1.5 / temperature 0.7 |
| 2 | `resplit` | 段内按标点再切 ≤16 字，每块仍 cut0；无标点按 code point 对半切 |
| 3 | `speed-0.95` | speed 0.95（最后手段） |

触发条件：超时、连接失败、5xx/429、400 `tts failed`、多 fragment、空音频、
“疑似复读”（时长 > 字数×350ms+1.2s 的 1.5 倍；或段内静音 ≥600ms，**但文本含
`，、：；…` 时不看静音**，因为整句合成里的逗号停顿是合法的）、
以及“疑似截断”（时长 < 字数×90ms+250ms 的 1/2，防吞字/提前结束）。
400 参数错误（如 `text_lang is required`）**不重试**。走完四级仍失败时 `retryable=false`。

错误码：`GSV_UNREACHABLE` / `GSV_TIMEOUT` / `GSV_HTTP_ERROR` / `GSV_BAD_AUDIO` /
`GSV_FRAGMENT_MISMATCH` / `GSV_EMPTY_AUDIO` / `GSV_SAMPLE_RATE_MISMATCH` /
`GSV_REPETITION` / `GSV_TRUNCATED` / `GSV_ABORTED`。每次调用都在 `error.attempts[]` 里留下逐级记录。

超时：单次请求默认 90s，四级总预算默认 300s（可配）。客户端还会校验服务端采样率，
不一致直接报错（否则写进整轨会变调）。失败兜底的 `16000Hz / 1s 空音频` 会被同时拦下。

### 6.3 PCM → WAV（对齐 ISSUE #4）

`packages/tts` 现在导出**生产用**的唯一实现：

```ts
import { encodeWav, writeWav, parseWav } from "@video/tts";

const bytes: Uint8Array = encodeWav(int16Pcm, 32_000); // 纯函数，同一 PCM 同一字节
writeWav("out/ch01.wav", int16Pcm, 32_000);            // Node 薄封装，自动建目录
```

44 字节头与旧的 render/eval 实现逐字节一致，但吃 `Int16Array`（`concatSegments()` 的产物），
不是 Float32；`encodeWav` 返回 `Uint8Array`，`writeWav` 只做落盘。
`packages/render/scripts/wav.ts` 与 `eval/src/render/wav.ts` 已改为 import 这个函数，
本地 RIFF 头删除，只保留占位音频合成逻辑；引用只出现在 CLI/scripts/test，不进 Remotion 浏览器组件。
字节级测试覆盖：44 字节头、PCM16/mono、采样率、data size、同 PCM 同字节、空 PCM、奇数 data 边界。

### 6.4 一条 chapter 的管线

```ts
import { GsvClient, fireflyProfile, resolveVoiceProfile, synthesizeChapter } from "@video/tts";

const voice = resolveVoiceProfile(fireflyProfile(), {});
const client = new GsvClient({ baseUrl: "http://127.0.0.1:9880" });

const { wavPath, segments, durationSamples, pcm } = await synthesizeChapter(
  { chapterId: "ch01", text: "为什么天空是蓝的？不是因为反射海洋。", voice },
  { client, cacheDir: "D:\\cache\\vibe-video\\tts" },
);
```

流程：`splitText` → 逐段 `GsvClient.synthesize` → `trimSilence` → `concatSegments` →
`writeWav`。`segments` 已是 spec.Segment[]，采样点恒等式误差 0。

chapter 级 trim 用 `DEFAULT_CHAPTER_TRIM_POLICY`：句首最多裁 1s（GPT-SoVITS 常带 ~1s
低能量头）、句内长静音压到 250ms、`……/——` 自动放宽到 600ms。单个 chapter 可用
`input.trimPolicy` 覆盖。

缓存（复用核心的键，不另造一套）：

```
cacheDir/segments/<sampleRate>/<segmentKey>.wav
cacheDir/chapters/<sampleRate>/<chapterKey>.wav
cacheDir/chapters/<sampleRate>/<chapterKey>.json   # 账本 + 上次运行统计
```

- 章缓存命中：**0 次 HTTP、0 次合成**，直接从 wav + 账本返回；
- 章未命中但段命中：只读段 wav，重拼账本，仍 0 次 HTTP；
- 改一句：只合成变化的那一段（`dirtySegmentIds` 精确到 `s002`）；
- 同一章里重复的句子是同一个 `segmentKey`，只进一次 GPU。

### 6.5 GPU 串行

`withGpuLock()` 同时提供进程内 promise 链与跨进程锁文件（默认 `<cacheDir>/gpu.lock`）。
TTS 合成默认在锁内执行；渲染侧只要用**同一个 lockPath**，就能实现 design §2.1 的
“TTS 与渲染不并发”。锁超时 10 分钟；2 小时以上且持有进程已不存在的残留锁会被自动清理。

### 6.6 启动配置与握手

生产启动必须用仓库内的 profile 配置：

```bash
# Firefly v2
pnpm --filter @video/tts gsv:serve firefly 9880
# SliverWolf v2Pro
pnpm --filter @video/tts gsv:serve silverwolf 9880
```

等价命令（从 GPT-SoVITS 引擎根目录）：

```bash
runtime\python.exe -I api_v2.py -c <repo>\packages\tts\config\tts_infer.firefly.yaml -p 9880
```

- `packages/tts/config/tts_infer.firefly.yaml`：v2 / Firefly-e15 / Firefly_e12_s1404；
- `packages/tts/config/tts_infer.silverwolf.yaml`：v2Pro / SliverWolf-e15 / SliverWolf_e8_s160；
- 两份配置都固定 `device: cuda`、`is_half: true`；权重路径相对引擎根目录；
- 引擎默认 `tts_infer.yaml` 的 `custom:` 只做兜底，已与 silverwolf 口径对齐。

> **引擎会改写 `-c` 文件**：api_v2 的 `TTS_Config.save_configs()` 在
> `init_t2s_weights` / `init_vits_weights` 时会把配置原地重写（还会按权重元数据
> 改写 version）。因此 `gsv:serve` 会先把 repo 配置字节复制到
> `D:\cache\vibe-video\gsv\<profile>.run.yaml`，把运行副本交给 `-c`；
> repo 配置始终是唯一真相源，`configHash` 也按 repo 文件算。
> 手工直接用 `-c <repo>/packages/tts/config/...` 会被引擎改写，不要这样做。

**握手**：`gsv:serve` 解析 api_v2 启动日志里的 `TTS Config` 块，返回并校验
`profileId / gpt / sovits / device / is_half / engineBuild / configHash`。
以下任一情况直接 fail-fast 并杀进程：

- `TTS_Config` 检测到 CUDA 不可用并回退 CPU（`device=cpu` 或日志出现 warning）；
- version / is_half / GPT / SoVITS 路径与 profile 配置不一致；
- 180s 内没有 `Uvicorn running on http`。

health JSON 落在 `D:\cache\vibe-video\gsv\<profile>.health.json`；对已有日志可离线复核：

```bash
pnpm --filter @video/tts gsv:health -- firefly D:\cache\vibe-video\gsv\firefly.log
```

### 6.7 音色 profile 与权重哈希

- `vp_firefly`：`GPT_weights/Firefly-e15.ckpt` + `SoVITS_weights/Firefly_e12_s1404.pth`；
  参考音从 `packages/tts/config/refs.firefly.json` 读取，默认 `neutral`。
- `vp_silverwolf`：`GPT_weights_v2Pro/SliverWolf-e15.ckpt` +
  `SoVITS_weights_v2Pro/SliverWolf_e8_s160.pth`；参考音与转写取
  `DATA/SliverWolf/asr_opt/slicer_opt.list`（尚未按情绪策展，暂以第一条作 `neutral` 占位）。
- `resolveVoiceProfile()` 先做 **配置一致性 + GPT/SoVITS 同角色校验**，再对配置、
  权重、每条参考音做 SHA-256。每个情绪有独立 `refVersion`：
  `configHash + gptHash + sovitsHash + refAudioHash + promptText + 参数 + engineBuild`；
  `voiceVersion` 等于默认参考音的 `refVersion`，旧调用方不受影响。
  改配置、换权重、换任意一条参考音都会只失效对应版本的段缓存。
- 路径默认 `D:\Soft\GPT-SoVITS\...`，可用 `GSV_ENGINE_ROOT` / `GSV_DATA_ROOT` 覆盖；
  权重不 vendor 进仓库。

报告当前 profile、权重 hash 与全部参考音版本：

```bash
pnpm --filter @video/tts voice:report
```

### 6.8 参考音库与按情绪路由

`packages/tts/config/refs.firefly.json` 是流萤的参考音清单：

```json
{
  "defaultRef": "neutral",
  "refs": {
    "neutral": { "file": "流萤/参考音频/感受当下....wav", "promptText": "感受当下，当下的风景，人还有梦。" },
    "sad":     { "file": "流萤/参考音频/人们为何选择沉睡....wav", "promptText": "人们为何选择沉睡？我想。是因为害怕从梦中醒来。" }
  }
}
```

- `file` 可写绝对路径，或相对 `GSV_DATA_ROOT` 的路径；
- `promptText` 必须与音频逐字一致（含标点），首次使用请试听校正；
- `neutral` 必须是陈述句、句尾下沉，**不要把问句当默认**；
- 未知情绪、缺 `defaultRef`、文件不存在、`promptText` 为空都会 fail-fast。

`refVoicesOf(resolved)` 把 profile 摊平成 `emotion → SynthVoice`，直接传给 pipeline：

```ts
import { fireflyProfile, refVoicesOf, resolveVoiceProfile, synthesizeChapter } from "@video/tts";

const voice = resolveVoiceProfile(fireflyProfile(), {});
const voiceRefs = refVoicesOf(voice);

await synthesizeChapter(
  {
    chapterId: "ch01",
    text: "很多人以为，效率是把时间塞满。其实，真正拉开差距的，是你敢不敢停下来。",
    voice,
    voiceRefs,
    defaultEmotion: "neutral",
    emotionFor: (text) => (text.includes("其实") ? "serious" : "neutral"),
  },
  { client, cacheDir: "D:\\cache\\vibe-video\\tts" },
);
```

不传 `voiceRefs` 时所有段都用 `voice`，旧行为不变。传了 `voiceRefs` 但 `emotion`
没有对应参考音，会在进 GPU 前报 `PIPELINE_REF_MISSING`，不做静默回退。

A/B 试听（同一段文本，逐条参考音各合成一遍）：

```bash
pnpm --filter @video/tts audition:refs firefly "真正拉开差距的是你敢不敢停下来。"
# 只看某一条 / 换 seed：
pnpm --filter @video/tts audition:refs firefly "…" --only neutral --seed 1
# 产物：<TTS_CACHE_DIR>/audition/<profile>/<emotion>.wav + summary.json
```

### 6.9 验收命令

```bash
pnpm --filter @video/tts typecheck
pnpm --filter @video/tts test

# 真实合成（先 gsv:serve 对应 profile）
pnpm --filter @video/tts smoke:firefly
pnpm --filter @video/tts smoke:silverwolf
```

## 依赖（AGENTS.md 铁律 7）

只新增 workspace 依赖 `@video/spec`（类型与 `roundDiv` / `contentHash` / `spokenText` 的唯一来源），没有任何第三方音频库：

| 能力 | 实现 | 为什么标准库够用 |
| --- | --- | --- |
| PCM 容器 | `Int16Array` | 拼接/裁剪只做整数搬运，不需要解码器 |
| 能量检测 | 手写帧内平均绝对值 | 句首尾静音检测不需要 VAD 模型 |
| 哈希 | `node:crypto` | SHA-256 是内建能力，权重按 1MB 分块流式读 |
| HTTP 客户端 | 全局 `fetch`（Node 22） | 一个 POST + AbortSignal 超时，不需要 axios/undici 依赖 |
| 测试 HTTP server | `node:http` | mock api_v2 只需要一个 `/tts` 路由 |
| 文件/锁 | `node:fs` + `wx` 标志 | 跨进程 GPU 锁不需要额外锁库 |
| 测试 | `node:test` + `tsx` | 与 `@video/spec` 同一套测试栈 |
