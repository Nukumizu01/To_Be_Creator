# services/align — 逐字强制对齐 sidecar

**输入**：一条整轨 `wav`（**只读**，不改写/不落盘）+ 已知稿子的段级账本（`id / text / startMs / endMs`）。
**输出**：逐字起止**采样点**（`t / segId / startSample / endSample / score / estimated`），
可直接喂给 `packages/spec` 的 `measurement.words[]`。

只做「已知文本 ↔ 音频」的强制对齐；切句、停顿表、合成不在本服务。

- 引擎：WhisperX + `jonatasgrosman/wav2vec2-large-xlsr-53-chinese-zh-cn`，**CPU**
- Python 3.11 独立 venv（不碰 `D:\Soft\GPT-SoVITS` 的 runtime）
- 模型缓存只落 `D:\cache\{hf,torch,nltk,uv-python}`，不写 C 盘
- 本机直连 `huggingface.co` 会超时：默认 `HF_ENDPOINT=https://hf-mirror.com`（可覆盖）

---

## 1. 安装

```powershell
powershell -ExecutionPolicy Bypass -File services\align\setup.ps1 -Warmup
```

`setup.ps1` 做的事：

1. `UV_PYTHON_INSTALL_DIR=D:\cache\uv-python`，用 uv 装 Python 3.11
2. 创建 `services\align\.venv`（独立，不影响 GPT-SoVITS）
3. `uv pip install -r requirements.txt --torch-backend=cpu`（CPU 版 torch 2.8）
4. 自检 `torch.cuda.is_available() == False`、`import whisperx`
5. `-Warmup` 时下载对齐模型与 nltk punkt 到 D 盘

---

## 2. 接口

两种入口共用同一个核心（`align/aligner.py`），**主接口是 HTTP**，CLI 是等价的一次性入口。

> 字段级冻结契约（输入/输出、`partial` 语义）见 [`CONTRACT.md`](./CONTRACT.md)；
> 最小样例见 `fixtures/request.sample.json` 与 `fixtures/response.sample.json`。

### 2.1 HTTP（主接口，模型常驻）

```powershell
.venv\Scripts\python.exe -m align.server --port 8787 --warmup
```

```http
POST /align
Content-Type: application/json

{
  "wavPath": "D:\\work\\voice.wav",
  "segments": [
    { "id": "s001", "text": "今天天气不错。", "startMs": 0,    "endMs": 2350 },
    { "id": "s002", "text": "我们出门走走吧。", "startMs": 2950, "endMs": 4800 }
  ]
}
```

```json
{
  "ok": true,
  "sampleRate": 32000,
  "durationSamples": 153600,
  "durationMs": 4800,
  "model": "jonatasgrosman/wav2vec2-large-xlsr-53-chinese-zh-cn",
  "device": "cpu",
  "elapsedMs": 8123,
  "partial": false,
  "checks": {
    "wordsMonotonic": true,
    "coverageComplete": true,
    "expectedWords": 12,
    "actualWords": 12,
    "firstWordAtSegmentStart": true,
    "lastWordAtSegmentEnd": true,
    "globalAdjustments": 0,
    "segmentsComplete": true,
    "requestedSegments": 2,
    "failedSegments": []
  },
  "segments": [
    {
      "id": "s001", "spokenChars": 6, "words": 6,
      "measured": 6, "estimated": 0, "hitRate": 1.0,
      "meanScore": 0.91, "leadOffsetMs": 18, "tailOffsetMs": 24,
      "elapsedMs": 1903, "warnings": []
    }
  ],
  "words": [
    { "t": "今", "segId": "s001", "startSample": 0, "endSample": 1831, "score": 0.93, "estimated": false }
  ]
}
```

- `GET /healthz` → `{ ok, model: { loaded, loading, model, cacheRoot, error } }`
- 可选字段：`language`（默认 `zh`）、`windowPadMs`（默认 60）、`minScore`（默认 0.5）、
  `reportPath`（给了才写审计报告，不设默认；验收脚本默认写 `out/align.report.json`，不入库）
- 每个 `segments[]` 的时间给 **`startMs/endMs` 或 `startSample/endSample` 至少一组**：
  `packages/spec` 的 `Segment` 只有采样点，TTS 拼接账本也只有采样点，
  所以**推荐只传采样点**（`startMs/endMs` 由采样点派生，仅用于报告，不参与对齐）；
  两组都给时必须与采样点一致（容差 `1ms + 1` 个采样点）
- `segments[].id` 与 spec 的 `SEGMENT_ID_PATTERN` 一致：`s001` … `s9999`
- `partial: true` 表示有段失败：此时 `checks.segmentsComplete = false`，
  `checks.failedSegments` 列出段 id。**这份 `words` 不能直接写 spec**
  （spec 要求每段都有词），调用方必须重跑失败段或整轨重跑
- `checks.coverageComplete` 只统计**成功段**的覆盖；判断「能否写 spec」请看 `segmentsComplete`
- 失败时 HTTP 4xx/5xx + `{ "ok": false, "error": { "code", "message", "detail?" } }`，
  **`words` 一定不存在**（不伪造时间）

#### 与 `packages/spec` 的对接（字段级）

```jsonc
// spec.chapters[i].script.segments[j] → 请求里的 segments[j]
{ "id": "s001", "text": "…", "startSample": 0, "endSample": 182495 }

// 响应的 words[] 就是 spec.chapters[i].measurement.words[]（字段一一对应）
{ "t": "今", "segId": "s001", "startSample": 0, "endSample": 1831, "score": 0.93, "estimated": false }
```

响应的 `sampleRate / durationSamples` 用来**核对** `measurement.asset` 与拼接账本一致；
asset 的写入者是 `packages/tts` 拼接器，对齐器只读（wav 必须由 `concatSegments().pcm`
按同一 `sampleRate` 落盘）。
`partial: true` 时不要写 spec：`segmentsComplete` 为 `false` 表示有段缺词。

### 2.2 CLI（stdin/stdout JSON，等价）

```powershell
# 契约模式：Node spawn，向 stdin 写 UTF-8 bytes（Python 侧已 reconfigure 为 utf-8）
# PowerShell 验证时用 cmd /c type，避免控制台编码转码：
cmd /c "type request.json | .venv\Scripts\python.exe -m align.cli > response.json"

# 便捷模式
.venv\Scripts\python.exe -m align.cli `
  --wav D:\work\voice.wav --segments segments.json `
  --out out/align.json --report out/align.report.json
```

stdout 只有 JSON（日志走 stderr）。退出码：`0` 成功 / `1` 部分段失败（`partial: true`）/ `2` 致命错误。

---

## 3. 规则实现（逐条对应需求）

| 规则 | 实现 |
| --- | --- |
| 逐段对齐，窗口 `[start-60ms, end+60ms]` | 每段单独裁窗口（采样点整数、夹在整轨内）→ 16k 重采样 → 一次 `whisperx.align`。误差不跨段 |
| `return_char_alignments=True` | 已开启；同时收集 whisperx 因 nltk 分句产生的**所有** subsegment 的 `chars` |
| `score < 0.5` → `estimated` | 低分/缺时间的字丢掉模型位置，按前后**实测锚点**线性插值 |
| 全局单调修正 | 段内 `start` 严格递增、`end ≤ 下一个 start`；全轨再跑一次单调检查（`globalAdjustments` 计数） |
| 每段命中率 | `segments[].hitRate = measured / spokenChars`，`estimated` 数量单独给 |
| 已知文本是唯一真相 | 模型返回的 char 序列只用来**提供时间**；用 `SequenceMatcher`（LCS）映射回原稿字符，替代/缺失都算 `estimated`，识别文本永不替换原文 |
| 覆盖完整 / 首字贴段首 | 首字 `startSample = segment.startSample`，末字 `endSample = segment.endSample`（`leadOffsetMs/tailOffsetMs` 记录贴近前的静音量，>300ms 报 `LEAD_SILENCE/TAIL_SILENCE`） |
| 不伪造时间 | 模型不可用 → `ALIGN_MODEL_UNAVAILABLE`；某段 0 个可信锚点 → `SEGMENT_ALIGN_EMPTY`，该段不产出 words |

词流只包含 `spokenText()` 的字（去掉标点/空白），与
`packages/spec/src/invariants.ts` 的 `spokenText` 规则逐字符一致，因此
`words.map(t).join("") === spokenText(segment.text)`。

---

## 4. 错误码

| code | HTTP | 含义 |
| --- | --- | --- |
| `BAD_REQUEST` | 400 | 请求结构不对 |
| `WAV_NOT_FOUND` | 404 | wavPath 不存在 |
| `AUDIO_UNREADABLE` | 422 | 读不了 wav（损坏 / 非 PCM） |
| `SEGMENT_BAD` / `SEGMENT_OVERLAP` | 400/422 | id/text/时间非法，或段重叠/乱序 |
| `SEGMENT_OUT_OF_RANGE` | 422 | 段超出音频时长 |
| `SEGMENT_EMPTY_TEXT` | 422 | 去掉标点后没有可读字 |
| `ALIGN_MODEL_UNAVAILABLE` | 503 | whisperx/torch 没装好 |
| `ALIGN_MODEL_LOAD_FAILED` | 503 | 模型下载/加载失败（检查 `D:\cache\hf`、网络） |
| `SEGMENT_ALIGN_EMPTY` | 422 | 该段没有可信锚点，拒绝均分伪造 |
| `ALIGN_INFERENCE_FAILED` | 500 | 单段推理异常（该段无 words） |
| `MONOTONIC_FIX_FAILED` | 500 | 修正后仍重叠/越界，拒绝输出坏数据 |
| `ALL_SEGMENTS_FAILED` | 422 | 所有段失败，无 words |

单段失败**不会**拖垮整条请求：响应 `200 + partial: true`，失败段在
`segments[]` 里标 `failed: true`，`errors[]` 给错误码，其余段照常输出。

---

## 5. 验收

```powershell
cd services\align
.venv\Scripts\python.exe -m pytest -q
.venv\Scripts\python.exe -m scripts.acceptance
```

`scripts.acceptance` 会：

1. 从 `D:\Soft\GPT-SoVITS\流萤\参考音频\*.wav`（只读）拼出
   `out/acceptance_3seg.wav`（3 段）和 `out/acceptance_90s.wav`（性能轨）
2. 用**真实文本**（文件名）跑 CLI
3. 检查：words 单调、每段文本覆盖完整、段首/段尾贴齐、段内不越界
4. 写 `out/align.report.json`（3 段，CI artifact / PR 附件，**不入库**）与
   `out/align.90s.report.json`（90s）
5. `out/` 已 gitignore；入库的报告样例见 `fixtures/align.report.sample.json`（相对路径）

### 实测（2026-11-30，Ryzen 9 / 16GB / CPU）

<!-- RESULTS:START -->

环境：Windows + Python 3.11.14 + torch 2.8.0+cpu + whisperx 3.8.6，模型
`jonatasgrosman/wav2vec2-large-xlsr-53-chinese-zh-cn`（1.2GB，缓存在 `D:\cache\hf`）。

素材：`D:\Soft\GPT-SoVITS\流萤\参考音频\*.wav`（只读；文件名即文本；32k/44.1k 混合，
统一重采样到 32k 后按停顿表拼接）。

**3 段验收轨**（20.3s / 76 字）：

| 段 | 命中率 | measured / words | estimated | meanScore | 该段耗时 |
| --- | --- | --- | --- | --- | --- |
| s001 | **100.0%** | 20 / 20 | 0 | 0.973 | 1306ms |
| s002 | **100.0%** | 30 / 30 | 0 | 0.975 | 1211ms |
| s003 | **96.2%** | 25 / 26 | 1 | 0.883 | 1048ms |

- 整轨 `checks` 全绿：单调、覆盖 76/76、首字 `startSample=0`、末字到结尾、`globalAdjustments=0`
- 推理 **3.4s**；CLI 冷启动 wall **21.0s**（含 ~17s 模型加载）
- HTTP 常驻（模型已 warm）同一请求 wall **2.4s**

**90s 性能轨**（93.1s / 15 段 / 291 字）：

- 总命中率 **98.3%**（286/291），`estimated` 5 个
- 逐段 92.3%–100%（低分集中在句尾语气词，如「哦」）
- 推理 **14.1s**（预算 60s），CLI 冷启动 wall **31.1s**
- 单调 / 覆盖 / 首尾贴合全部通过

**10 分钟估算**：

```
纯推理  14.1s × (600s / 93.1s) ≈ 91s
冷启动  + 一次模型加载 ≈ 17s      → ≈ 108s
HTTP 常驻（推荐）             → ≈ 91s
```

结论：10 分钟音频 **约 1.5–2 分钟**，CPU 完全可接受；HTTP warm 模式下没有重复加载成本。
<!-- RESULTS:END -->

---

## 6. 依赖说明（AGENTS.md 铁律 7）

| 依赖 | 为什么标准库不够 |
| --- | --- |
| `whisperx` | 提供 CTC 强制对齐算法（trellis / backtrack / char 合并）与 char 置信度；标准库没有声学模型与对齐解码 |
| `torch` + `torchaudio` (CPU) | wav2vec2 推理 + 16k 重采样；纯 Python 跑不动 300M 参数模型 |
| `transformers` | Wav2Vec2 权重/processor 加载（由 whisperx 依赖） |
| `numpy` / `soundfile` | wav 解码与波形数组；`wave` 模块只支持 PCM 且不能读 float32/24bit，还要自己处理重采样 |
| `fastapi` + `uvicorn` | HTTP 契约；`http.server` 手写并发/JSON/错误处理不划算 |
| `pytest` | 单测（dev only） |

没有引入 GPU 版 torch，也没有引入 ffmpeg（本机没有，且 soundfile 足够）。

---

## 7. 已知限制

- 时间精度上限来自 WhisperX：它把 char 时间四舍五入到 **1ms**，再换算成采样点；
  `score` 是 CTC 路径置信度，不是字级概率校准值。
- 只给 `startMs/endMs` 时，段边界有一次毫秒取整（≤0.5ms = 32k 下 ≤16 采样点）。
  TTS 侧传 `startSample/endSample` 可消除这次取整（推荐）。
- HTTP 常驻进程的对齐模型在**启动时**按 `--language` 固定；请求体里的 `language`
  与启动语言不一致会直接返回 `400 BAD_REQUEST`（不静默用错模型）。
  要切 `en` 请用 `--language en` 重启；CLI 每次新建 manager，`--language` 即时生效。
- 段首/段尾贴合是**有意设计**（spec 要求整章词流从 0 到结尾、停顿归前一镜）。
  若某段开头有 >300ms 静音，报告会出 `LEAD_SILENCE`，提示上游 VAD 没裁干净。
- 对齐模型按 `language` 选择；目前只内置 `zh` / `en` 默认值，其他语言用 `--model` 指定。
- 一个进程串行推理（whisperx 模型不是线程安全的）；HTTP 侧用全局锁。
