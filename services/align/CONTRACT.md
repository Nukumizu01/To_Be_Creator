# services/align 接口契约（冻结）

> 版本：0.1.0（2026-11-30 冻结）
> 适用：`POST /align`（HTTP）与 `python -m align.cli`（stdin/stdout JSON），两者共用 `align.aligner.align_request`，字段完全一致。
> 样例：`fixtures/request.sample.json`、`fixtures/response.sample.json`（单段 `s001`，不含音频文件）。

---

## 1. 输入：整轨 wav + 段账本

```json
{
  "wavPath": "D:\\work\\voice.wav",
  "segments": [
    { "id": "s001", "text": "今天天气不错。", "startSample": 0, "endSample": 64000 }
  ]
}
```

| 字段 | 类型 | 必需 | 说明 |
| --- | --- | --- | --- |
| `wavPath` | string | 是 | 整轨 wav 的绝对/相对路径。必须能解码（PCM / float wav） |
| `segments` | array | 是 | 非空；按时间顺序、段间不重叠 |
| `segments[].id` | string | 是 | `s001` … `s9999`（与 `packages/spec` 的 `SEGMENT_ID_PATTERN` 一致，章内唯一） |
| `segments[].text` | string | 是 | 原稿文本；去掉标点/空白后必须有字（朗读文本是唯一真相） |
| `segments[].startSample` | int | 二选一 | 段起点采样点（含），≥0 |
| `segments[].endSample` | int | 二选一 | 段终点采样点（不含），> `startSample` |
| `segments[].startMs` / `endMs` | int | 二选一 | 只有没有采样点时才需要；与采样点同时给时必须一致（容差 `1ms + 1` 采样点） |
| `language` | string | 否 | 默认 `zh`。HTTP 常驻进程的语言在启动时固定，不一致返回 `400` |
| `windowPadMs` | int | 否 | 对齐窗口外扩，默认 `60`，范围 `0..1000` |
| `minScore` | number | 否 | 低于该分数标 `estimated`，默认 `0.5`，范围 `0..1` |
| `reportPath` | string | 否 | **仅 HTTP**：把不含 `words` 的审计报告写到该路径；不设默认，验收脚本默认写 `out/align.report.json`（不入库） |

**时间只给一组**：`startSample/endSample` 或 `startMs/endMs`。
TTS 拼接账本（`packages/tts` 的 `concatSegments()`）本来就有精确采样点，**推荐只传采样点**；
毫秒与采样点同时给时，采样点优先，毫秒只做一致性校验。

---

## 2. 输出：逐字采样点 + 审计信息

```json
{
  "ok": true,
  "sampleRate": 32000,
  "durationSamples": 64000,
  "durationMs": 2000,
  "partial": false,
  "checks": {
    "wordsMonotonic": true,
    "coverageComplete": true,
    "expectedWords": 6,
    "actualWords": 6,
    "firstWordAtSegmentStart": true,
    "lastWordAtSegmentEnd": true,
    "globalAdjustments": 0,
    "segmentsComplete": true,
    "requestedSegments": 1,
    "failedSegments": []
  },
  "words": [
    { "t": "今", "segId": "s001", "startSample": 0, "endSample": 8000, "score": 0.96, "estimated": false }
  ]
}
```

完整字段见 `fixtures/response.sample.json`。关键点：

| 字段 | 说明 |
| --- | --- |
| `words[].t` | 单个朗读字（标点/空白不出现） |
| `words[].segId` | 指回请求里的 `segments[].id` |
| `words[].startSample` / `endSample` | **整数采样点**（唯一时间真相）；`endSample` 不含 |
| `words[].score` | CTC 置信度，`0..1`（保留 4 位小数） |
| `words[].estimated` | `true` 表示该字是插值（`score < minScore` 或缺时间） |
| `sampleRate` / `durationSamples` | 回显 wav 的真相，供调用方**核对**拼接账本；`measurement.asset` 的写入者仍是拼接器（对齐器只读，不写段/资产） |
| `segments[]` | 每段命中率、`measured/estimated`、窗口、首尾静音偏移；失败段带 `failed: true` |

`words[]` 与 `packages/spec` 的 `Word` **字段一一对应**，可直接写入
`chapter.measurement.words[]`；不需要重排、不需要再取整。

### 输出不变量（每次成功响应都保证）

1. 首字 `startSample` = 首个成功段的 `startSample`（整章第一段即 0）
2. 末字 `endSample` = 末个成功段的 `endSample`（整章末段即整轨结尾）
3. 词流单调不重叠：`words[i].startSample >= words[i-1].endSample`
4. 每段词流拼起来 = 该段 `spokenText()`，且字都落在段窗口 `[startSample, endSample)` 内
5. 不伪造时间：没有可信锚点的段直接失败，不产出该段 words

---

## 3. `partial` / `segmentsComplete` 语义（冻结）

| 情况 | HTTP | `ok` | `partial` | `segmentsComplete` | `words` | 调用方动作 |
| --- | --- | --- | --- | --- | --- | --- |
| 全部成功 | 200 | true | false | true | 完整 | 可以写 spec |
| 部分段失败 | 200 | true | true | false | 缺失败段 | **禁止写 spec**；看 `checks.failedSegments` 重跑失败段或整轨 |
| 全部段失败 | 422 | false | — | — | **不存在** | 按 `error.code` 处理 |
| 请求/模型错误 | 4xx/5xx | false | — | — | **不存在** | 按 `error.code` 处理 |

- `partial = (errors.length > 0)`；失败段在 `segments[]` 里是 `failed: true` 且带 `errorCode`。
- `checks.segmentsComplete = (成功段数 == 请求段数)`；**判断「能否写 spec」只看这个字段**。
- `checks.coverageComplete` 只统计**成功段**的字数覆盖，`partial: true` 时它仍可能是 `true`，**不能**单独用它判断。
- `checks.failedSegments` 是失败段 id 数组；`checks.requestedSegments` 是请求段数。
- spec 要求每段都有词（`SEGMENT_WORD_MISSING`），所以 `partial: true` 的响应**一定不能**直接落成 `VideoSpec`。

---

## 4. 错误对象

```json
{ "ok": false, "error": { "code": "SEGMENT_ALIGN_EMPTY", "message": "…", "detail": { "segmentId": "s002" } } }
```

- 错误响应**没有** `words` 字段（不产出半真半假的词流）。
- 错误码与 HTTP 状态：`BAD_REQUEST` 400、`WAV_NOT_FOUND` 404、
  `AUDIO_UNREADABLE` / `SEGMENT_OUT_OF_RANGE` / `SEGMENT_OVERLAP` / `SEGMENT_EMPTY_TEXT` / `SEGMENT_ALIGN_EMPTY` / `ALL_SEGMENTS_FAILED` 422、
  `ALIGN_MODEL_UNAVAILABLE` / `ALIGN_MODEL_LOAD_FAILED` 503、`ALIGN_INFERENCE_FAILED` / `MONOTONIC_FIX_FAILED` / `INTERNAL` 500。
- 完整错误码表见 `README.md` §4。

---

## 5. CLI 契约（与 HTTP 等价）

```powershell
# 契约模式：stdin 读完整 JSON，stdout 只写 JSON（日志走 stderr）
python -m align.cli < request.json > response.json

# 便捷模式（报告默认落 out/，该目录已 gitignore）
python -m align.cli --wav voice.wav --segments segments.json --out out/align.json --report out/align.report.json
```

- 退出码：`0` 全部成功 / `1` `partial: true` / `2` 致命错误（`ok: false`）。
- `--segments` 接受数组，或 `{ "segments": [...] }`（便于直接传 TTS 账本）。
- stdin/stdout 强制 UTF-8；Windows 控制台验证时用 `cmd /c "type request.json | …"` 避免转码。
- `--language` / `--pad-ms` / `--min-score` / `--model` 对应 HTTP 字段；CLI 每次新建模型，语言即时生效。

---

## 6. 非目标

- 不写 wav、不落盘音频：输入 wav **只读**；只有调用方显式给 `reportPath`（HTTP）或
  `--out` / `--report`（CLI）时才写文件。对齐器不改写 `segments` / `measurement.asset`。
- 不做切句、停顿表、合成、trim（属于 `packages/tts` / GPT-SoVITS）。
- 不写 spec、不决定镜头、不算帧（属于 `packages/spec` / shots / resolve）。
- 不返回毫秒级词时间；毫秒只是报告里的派生量。
