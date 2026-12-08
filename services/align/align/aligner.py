"""核心：逐段强制对齐 → 整轨词流。

流程（每一段独立）：
  1. 取窗口 [start-60ms, end+60ms]（采样点整数，窗口夹在整轨内）
  2. 重采样到 16k，喂给 WhisperX（return_char_alignments=True）
  3. 把模型返回的 char 序列用 SequenceMatcher 映射回**已知文本**的每个字
     （识别文本永远不当作原文；原文是唯一真相）
  4. score < 0.5 / 缺时间的字标 estimated，用前后实测锚点插值
  5. 段内单调修正 + 首字贴段首、末字贴段尾（覆盖完整）
  6. 全轨再次单调修正并断言

时间只落整数采样点；毫秒只是报告里的派生量。
"""

from __future__ import annotations

import difflib
import math
import re
import time
from dataclasses import dataclass, field
from typing import Any, Iterable, Sequence

import numpy as np

from .audio import AudioClip, load_wav
from .errors import AlignError, ErrorCode
from .model import AlignModelManager, LoadedModel
from .text import spoken_text
from .timing import ms_to_sample, round_half_up, sample_to_ms

MODEL_SAMPLE_RATE = 16000
DEFAULT_PAD_MS = 60
DEFAULT_MIN_SCORE = 0.5
# 与 packages/spec/src/primitives.ts 的 SEGMENT_ID_PATTERN 完全一致（s001 … s9999）。
SEGMENT_ID_RE = re.compile(r"^s\d{3,4}$")


# --------------------------------------------------------------------------- #
# 请求
# --------------------------------------------------------------------------- #


@dataclass(frozen=True)
class SegmentRequest:
    id: str
    text: str
    # 采样点是真相；毫秒与采样点**至少给一组**。
    start_ms: int | None = None
    end_ms: int | None = None
    # TTS 账本可以直接给采样点（真相）；只给毫秒时按 round(ms*sr/1000) 派生。
    start_sample: int | None = None
    end_sample: int | None = None

    @property
    def spoken(self) -> str:
        return spoken_text(self.text)

    def start_at(self, sample_rate: int) -> int:
        if self.start_sample is not None:
            return self.start_sample
        assert self.start_ms is not None  # parse_request 保证 ms / sample 至少一组
        return ms_to_sample(self.start_ms, sample_rate)

    def end_at(self, sample_rate: int) -> int:
        if self.end_sample is not None:
            return self.end_sample
        assert self.end_ms is not None
        return ms_to_sample(self.end_ms, sample_rate)

    def start_ms_at(self, sample_rate: int) -> int:
        """报告/窗口用；只给采样点时按采样点派生，绝不反向写回。"""
        if self.start_ms is not None:
            return self.start_ms
        return sample_to_ms(self.start_at(sample_rate), sample_rate)

    def end_ms_at(self, sample_rate: int) -> int:
        if self.end_ms is not None:
            return self.end_ms
        return sample_to_ms(self.end_at(sample_rate), sample_rate)


@dataclass(frozen=True)
class AlignRequest:
    wav_path: str
    segments: tuple[SegmentRequest, ...]
    language: str = "zh"
    pad_ms: int = DEFAULT_PAD_MS
    min_score: float = DEFAULT_MIN_SCORE


def _require_int(value: Any, name: str) -> int:
    if isinstance(value, bool) or not isinstance(value, int):
        raise AlignError(ErrorCode.BAD_REQUEST, f"{name} 必须是整数毫秒", {"actual": repr(value)})
    return value


def parse_request(payload: Any) -> AlignRequest:
    if not isinstance(payload, dict):
        raise AlignError(ErrorCode.BAD_REQUEST, "请求体必须是 JSON object")

    wav_path = payload.get("wavPath")
    if not isinstance(wav_path, str) or not wav_path.strip():
        raise AlignError(ErrorCode.BAD_REQUEST, "wavPath 必须是非空字符串")

    raw_segments = payload.get("segments")
    if not isinstance(raw_segments, list) or not raw_segments:
        raise AlignError(ErrorCode.BAD_REQUEST, "segments 必须是非空数组")

    language = payload.get("language", "zh")
    if not isinstance(language, str) or not language:
        raise AlignError(ErrorCode.BAD_REQUEST, "language 必须是语言码（默认 zh）")

    pad_ms = payload.get("windowPadMs", DEFAULT_PAD_MS)
    pad_ms = _require_int(pad_ms, "windowPadMs")
    if not 0 <= pad_ms <= 1000:
        raise AlignError(ErrorCode.BAD_REQUEST, "windowPadMs 必须在 0..1000")

    min_score = payload.get("minScore", DEFAULT_MIN_SCORE)
    if isinstance(min_score, bool) or not isinstance(min_score, (int, float)):
        raise AlignError(ErrorCode.BAD_REQUEST, "minScore 必须是 0..1 的数字")
    min_score = float(min_score)
    if not 0.0 <= min_score <= 1.0:
        raise AlignError(ErrorCode.BAD_REQUEST, "minScore 必须在 0..1")

    seen: set[str] = set()
    segments: list[SegmentRequest] = []
    previous_end: int | None = None
    for index, raw in enumerate(raw_segments):
        path = f"segments[{index}]"
        if not isinstance(raw, dict):
            raise AlignError(ErrorCode.SEGMENT_BAD, f"{path} 必须是 object")

        seg_id = raw.get("id")
        if not isinstance(seg_id, str) or not SEGMENT_ID_RE.match(seg_id):
            raise AlignError(
                ErrorCode.SEGMENT_BAD,
                f"{path}.id 必须是 s001 形式（packages/spec 的 segment.id 规则）",
                {"actual": repr(seg_id)},
            )
        if seg_id in seen:
            raise AlignError(ErrorCode.SEGMENT_BAD, f"{path}.id 重复：{seg_id}")
        seen.add(seg_id)

        text = raw.get("text")
        if not isinstance(text, str) or not text:
            raise AlignError(ErrorCode.SEGMENT_BAD, f"{path}.text 必须是非空字符串")

        raw_start_ms = raw.get("startMs")
        raw_end_ms = raw.get("endMs")
        if (raw_start_ms is None) != (raw_end_ms is None):
            raise AlignError(
                ErrorCode.SEGMENT_BAD,
                f"{path}.startMs / endMs 必须同时给或同时不给（也可以只给采样点）",
                {"segmentId": seg_id},
            )

        start_ms: int | None = None
        end_ms: int | None = None
        if raw_start_ms is not None:
            start_ms = _require_int(raw_start_ms, f"{path}.startMs")
            end_ms = _require_int(raw_end_ms, f"{path}.endMs")
            if start_ms < 0:
                raise AlignError(ErrorCode.SEGMENT_BAD, f"{path}.startMs 不能为负", {"actual": start_ms})
            if end_ms <= start_ms:
                raise AlignError(
                    ErrorCode.SEGMENT_BAD,
                    f"{path} 长度必须为正：endMs({end_ms}) 必须大于 startMs({start_ms})",
                )
            if previous_end is not None and start_ms < previous_end:
                raise AlignError(
                    ErrorCode.SEGMENT_OVERLAP,
                    f"{path} 与上一段重叠：startMs({start_ms}) < 上一段 endMs({previous_end})",
                    {"segmentId": seg_id, "previousEndMs": previous_end},
                )
            previous_end = end_ms

        if not spoken_text(text):
            raise AlignError(
                ErrorCode.SEGMENT_EMPTY_TEXT,
                f"{path} 去掉标点/空白后没有可读字（词流不能为空）",
                {"segmentId": seg_id, "text": text},
            )

        raw_start_sample = raw.get("startSample")
        raw_end_sample = raw.get("endSample")
        if (raw_start_sample is None) != (raw_end_sample is None):
            raise AlignError(
                ErrorCode.SEGMENT_BAD,
                f"{path}.startSample / endSample 必须同时给或同时不给",
                {"segmentId": seg_id},
            )
        start_sample: int | None = None
        end_sample: int | None = None
        if raw_start_sample is not None:
            start_sample = _require_int(raw_start_sample, f"{path}.startSample")
            end_sample = _require_int(raw_end_sample, f"{path}.endSample")
            if start_sample < 0 or end_sample <= start_sample:
                raise AlignError(
                    ErrorCode.SEGMENT_BAD,
                    f"{path} 采样点非法：startSample({start_sample}) 必须 >=0 且 endSample({end_sample}) 更大",
                )

        if start_ms is None and start_sample is None:
            raise AlignError(
                ErrorCode.SEGMENT_BAD,
                f"{path} 缺少时间：给 startMs/endMs，或 TTS 账本的 startSample/endSample（推荐）",
                {"segmentId": seg_id},
            )

        segments.append(
            SegmentRequest(
                id=seg_id,
                text=text,
                start_ms=start_ms,
                end_ms=end_ms,
                start_sample=start_sample,
                end_sample=end_sample,
            )
        )

    return AlignRequest(
        wav_path=wav_path.strip(),
        segments=tuple(segments),
        language=language,
        pad_ms=pad_ms,
        min_score=min_score,
    )


def validate_against_audio(request: AlignRequest, clip: AudioClip) -> None:
    sr = clip.sample_rate
    total_ms = sample_to_ms(clip.n_samples, sr)
    # 1ms 的毫秒取整在 32k 下最多 16 个采样点；给 1ms+1 的容差。
    tolerance = max(1, round_half_up(sr / 1000.0) + 1)
    previous_end_sample: int | None = None
    for seg in request.segments:
        start_sample = seg.start_at(sr)
        end_sample = seg.end_at(sr)

        # 只给采样点时 parse 阶段没有 ms 可比较，在这里统一做顺序/重叠检查。
        if start_sample < 0 or end_sample <= start_sample:
            raise AlignError(
                ErrorCode.SEGMENT_BAD,
                f"段 {seg.id} 采样点非法：startSample({start_sample}) 必须 >=0 且 endSample({end_sample}) 更大",
                {"segmentId": seg.id, "startSample": start_sample, "endSample": end_sample},
            )
        if previous_end_sample is not None and start_sample < previous_end_sample:
            raise AlignError(
                ErrorCode.SEGMENT_OVERLAP,
                f"段 {seg.id} 与上一段重叠：startSample({start_sample}) < 上一段 endSample({previous_end_sample})",
                {"segmentId": seg.id, "previousEndSample": previous_end_sample},
            )
        previous_end_sample = end_sample

        if end_sample > clip.n_samples:
            raise AlignError(
                ErrorCode.SEGMENT_OUT_OF_RANGE,
                f"段 {seg.id} 的终点({end_sample} 采样点 / {sample_to_ms(end_sample, sr)}ms) 超出音频时长 {total_ms}ms",
                {"segmentId": seg.id, "durationMs": total_ms, "durationSamples": clip.n_samples},
            )
        if (
            seg.start_ms is not None
            and seg.end_ms is not None
            and seg.start_sample is not None
            and seg.end_sample is not None
        ):
            if abs(ms_to_sample(seg.start_ms, sr) - seg.start_sample) > tolerance or abs(
                ms_to_sample(seg.end_ms, sr) - seg.end_sample
            ) > tolerance:
                raise AlignError(
                    ErrorCode.SEGMENT_BAD,
                    f"段 {seg.id} 的 startMs/endMs 与 startSample/endSample 不一致（同一字段只能有一个写入者）",
                    {
                        "segmentId": seg.id,
                        "startMs": seg.start_ms,
                        "startSample": seg.start_sample,
                        "expectedStartSample": ms_to_sample(seg.start_ms, sr),
                        "endMs": seg.end_ms,
                        "endSample": seg.end_sample,
                        "expectedEndSample": ms_to_sample(seg.end_ms, sr),
                        "toleranceSamples": tolerance,
                    },
                )


# --------------------------------------------------------------------------- #
# 结果
# --------------------------------------------------------------------------- #


@dataclass
class AlignedWord:
    t: str
    seg_id: str
    start_sample: int
    end_sample: int
    score: float
    estimated: bool

    def to_dict(self) -> dict[str, Any]:
        return {
            "t": self.t,
            "segId": self.seg_id,
            "startSample": int(self.start_sample),
            "endSample": int(self.end_sample),
            "score": round(float(self.score), 4),
            "estimated": bool(self.estimated),
        }


@dataclass
class AlignResult:
    wav_path: str
    sample_rate: int
    duration_samples: int
    model: str | None
    device: str
    elapsed_ms: int
    words: list[dict[str, Any]]
    segments: list[dict[str, Any]]
    warnings: list[dict[str, Any]] = field(default_factory=list)
    errors: list[dict[str, Any]] = field(default_factory=list)
    checks: dict[str, Any] = field(default_factory=dict)
    partial: bool = False

    def to_dict(self) -> dict[str, Any]:
        return {
            "ok": True,
            "wavPath": self.wav_path,
            "sampleRate": self.sample_rate,
            "durationSamples": self.duration_samples,
            "durationMs": sample_to_ms(self.duration_samples, self.sample_rate),
            "model": self.model,
            "device": self.device,
            "elapsedMs": self.elapsed_ms,
            "partial": self.partial,
            "checks": self.checks,
            "warnings": self.warnings,
            "errors": self.errors,
            "segments": self.segments,
            "words": self.words,
        }

    def to_report(self) -> dict[str, Any]:
        """align.report.json：不含 words，只留审计信息。"""
        return {
            "ok": True,
            "wavPath": self.wav_path,
            "sampleRate": self.sample_rate,
            "durationSamples": self.duration_samples,
            "durationMs": sample_to_ms(self.duration_samples, self.sample_rate),
            "model": self.model,
            "device": self.device,
            "elapsedMs": self.elapsed_ms,
            "partial": self.partial,
            "checks": self.checks,
            "warnings": self.warnings,
            "errors": self.errors,
            "segments": self.segments,
        }


# --------------------------------------------------------------------------- #
# 对齐
# --------------------------------------------------------------------------- #


def _to_16k(wave: np.ndarray, sample_rate: int) -> np.ndarray:
    if sample_rate == MODEL_SAMPLE_RATE:
        return np.ascontiguousarray(wave, dtype=np.float32)
    import torch
    import torchaudio

    tensor = torch.from_numpy(np.ascontiguousarray(wave, dtype=np.float32))
    out = torchaudio.functional.resample(tensor, sample_rate, MODEL_SAMPLE_RATE)
    return out.numpy().astype(np.float32, copy=False)


def _run_whisperx(
    wave16: np.ndarray,
    text: str,
    loaded: LoadedModel,
    segment_id: str,
) -> list[dict[str, Any]]:
    import whisperx

    duration_s = len(wave16) / float(MODEL_SAMPLE_RATE)
    try:
        result = whisperx.align(
            [{"start": 0.0, "end": duration_s, "text": text}],
            loaded.model,
            loaded.metadata,
            wave16,
            "cpu",
            return_char_alignments=True,
            print_progress=False,
        )
    except Exception as exc:  # noqa: BLE001
        raise AlignError(
            ErrorCode.ALIGN_INFERENCE_FAILED,
            f"段 {segment_id} WhisperX 推理失败（没有产出该段任何时间）",
            {"segmentId": segment_id, "reason": f"{type(exc).__name__}: {exc}"},
        ) from exc

    segments = result.get("segments") if isinstance(result, dict) else None
    if not segments:
        return []
    # whisperx 会按 nltk 句子把一段再切成多个 subsegment，chars 分散在各段里，
    # 必须按顺序全部收集（只取 segments[0] 会丢字）。
    chars: list[dict[str, Any]] = []
    for part in segments:
        part_chars = part.get("chars") if isinstance(part, dict) else None
        if isinstance(part_chars, list):
            chars.extend(part_chars)
    return chars


def _expand_raw_chars(raw_chars: Sequence[dict[str, Any]]) -> list[tuple[str, Any, Any, Any]]:
    """把 whisperx 的 chars 展开成「单字 + 时间」，兼容多字条目。"""
    out: list[tuple[str, Any, Any, Any]] = []
    for entry in raw_chars:
        if not isinstance(entry, dict):
            continue
        chunk = entry.get("char")
        if not isinstance(chunk, str) or not chunk:
            continue
        for piece in chunk:
            if piece.isspace():
                continue
            out.append((piece, entry.get("start"), entry.get("end"), entry.get("score")))
    return out


def _map_chars(
    text_chars: Sequence[str], raw: Sequence[tuple[str, Any, Any, Any]]
) -> list[tuple[str, Any, Any, Any] | None]:
    """已知文本 ↔ 模型 char 序列：LCS 锚定，代替/缺失的字留 None。"""
    mapped: list[tuple[str, Any, Any, Any] | None] = [None] * len(text_chars)
    model_chars = [item[0] for item in raw]
    matcher = difflib.SequenceMatcher(a=list(text_chars), b=model_chars, autojunk=False)
    for tag, i1, i2, j1, j2 in matcher.get_opcodes():
        if tag == "equal":
            for k in range(i2 - i1):
                mapped[i1 + k] = raw[j1 + k]
        elif tag == "replace":
            # 同音错字按位置配对（路线 C 的「残余配对」同款规则）
            for k in range(min(i2 - i1, j2 - j1)):
                mapped[i1 + k] = raw[j1 + k]
        # insert（模型多出来的字）忽略；delete（文本缺字）留 None 等插值
    return mapped


def _finite(value: Any) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(float(value))


def _interpolate_gaps(spans: list[list[int] | None], lo: int, hi: int) -> None:
    """未知字按前后实测锚点线性铺满；没有锚点的一侧贴段边界。"""
    n = len(spans)
    i = 0
    while i < n:
        if spans[i] is not None:
            i += 1
            continue
        j = i
        while j < n and spans[j] is None:
            j += 1
        k = j - i
        left = spans[i - 1][1] if i > 0 and spans[i - 1] is not None else lo
        right = spans[j][0] if j < n and spans[j] is not None else hi

        if right - left >= k:
            bounds = [left]
            for t in range(1, k):
                bounds.append(max(bounds[-1] + 1, left + round_half_up((right - left) * t / k)))
            bounds.append(right)
            for t in range(k):
                spans[i + t] = [bounds[t], bounds[t + 1]]
        else:
            # 锚点间距比字数还小（极短段）：先一字符一个采样点，交给 _fit 顺延
            for t in range(k):
                spans[i + t] = [left + t, left + t + 1]
        i = j


def _fit_spans(spans: list[list[int] | None], lo: int, hi: int) -> None:
    """段内单调修正：起点严格递增，终点不越过下一个起点，整段落在 [lo, hi]。"""
    n = len(spans)
    if n == 0:
        raise AlignError(ErrorCode.MONOTONIC_FIX_FAILED, "段内没有字")
    if hi - lo < n:
        raise AlignError(
            ErrorCode.MONOTONIC_FIX_FAILED,
            f"段太短：{hi - lo} 个采样点放不下 {n} 个字",
            {"availableSamples": hi - lo, "chars": n},
        )

    filled: list[list[int]] = []
    for span in spans:
        if span is None:  # 理论上插值后不应出现
            raise AlignError(ErrorCode.MONOTONIC_FIX_FAILED, "插值后仍有未知字")
        filled.append([int(span[0]), int(span[1])])

    # 1) 起点单调（至少 +1 采样点）
    starts = [max(lo, min(hi - 1, s)) for s, _ in filled]
    for i in range(1, n):
        starts[i] = max(starts[i], starts[i - 1] + 1)
    if starts[-1] > hi - 1:
        starts[-1] = hi - 1
        for i in range(n - 2, -1, -1):
            starts[i] = min(starts[i], starts[i + 1] - 1)
    starts[0] = lo
    for i in range(1, n):
        starts[i] = max(starts[i], starts[i - 1] + 1)

    # 2) 终点：不越过下一个起点；末字贴段尾
    ends: list[int] = []
    for i, (_, end) in enumerate(filled):
        upper = starts[i + 1] if i + 1 < n else hi
        end = min(max(int(end), starts[i] + 1), upper)
        ends.append(end)
    ends[-1] = hi

    for i in range(n):
        if not (lo <= starts[i] < ends[i] <= hi):
            raise AlignError(
                ErrorCode.MONOTONIC_FIX_FAILED,
                "单调修正后仍越界",
                {"index": i, "start": starts[i], "end": ends[i], "lo": lo, "hi": hi},
            )
        if i > 0 and starts[i] < ends[i - 1]:
            raise AlignError(
                ErrorCode.MONOTONIC_FIX_FAILED,
                "单调修正后仍有重叠",
                {"index": i, "start": starts[i], "previousEnd": ends[i - 1]},
            )

    for i in range(n):
        spans[i] = [starts[i], ends[i]]


def _align_segment(
    clip: AudioClip,
    seg: SegmentRequest,
    loaded: LoadedModel,
    pad_ms: int,
    min_score: float,
) -> tuple[list[AlignedWord], dict[str, Any]]:
    t0 = time.perf_counter()
    sr = clip.sample_rate

    seg_start = seg.start_at(sr)
    seg_end = seg.end_at(sr)
    pad_samples = ms_to_sample(pad_ms, sr)
    win_start = max(0, seg_start - pad_samples)
    win_end = min(clip.n_samples, seg_end + pad_samples)
    if win_end - win_start < 2:
        raise AlignError(
            ErrorCode.SEGMENT_OUT_OF_RANGE,
            f"段 {seg.id} 的窗口为空",
            {"segmentId": seg.id, "windowStart": win_start, "windowEnd": win_end},
        )

    chars = list(seg.spoken)
    wave16 = _to_16k(clip.samples[win_start:win_end], sr)
    raw_chars = _run_whisperx(wave16, seg.spoken, loaded, seg.id)
    mapped = _map_chars(chars, _expand_raw_chars(raw_chars))

    spans: list[list[int] | None] = []
    scores: list[float] = []
    estimated: list[bool] = []
    measured_first_start: int | None = None
    measured_last_end: int | None = None

    for entry in mapped:
        if entry is None:
            spans.append(None)
            scores.append(0.0)
            estimated.append(True)
            continue
        _ch, raw_start, raw_end, raw_score = entry
        score = float(raw_score) if _finite(raw_score) else 0.0
        score = max(0.0, min(1.0, score))
        scores.append(score)

        good_time = _finite(raw_start) and _finite(raw_end) and float(raw_end) > float(raw_start)
        if not good_time or score < min_score:
            spans.append(None)
            estimated.append(True)
            continue

        start = win_start + round_half_up(float(raw_start) * sr)
        end = win_start + round_half_up(float(raw_end) * sr)
        start = max(win_start, min(start, win_end - 1))
        end = max(start + 1, min(end, win_end))
        spans.append([start, end])
        estimated.append(False)
        if measured_first_start is None:
            measured_first_start = start
        measured_last_end = end

    total = len(chars)
    measured = sum(1 for flag in estimated if not flag)
    if measured == 0:
        if total == 1:
            # 单字段没有句内分配问题：段边界就是该字边界，只标 estimated。
            spans[0] = [seg_start, seg_end]
            scores[0] = 0.0
            estimated[0] = True
        else:
            raise AlignError(
            ErrorCode.SEGMENT_ALIGN_EMPTY,
            f"段 {seg.id} 没有可信对齐锚点（{total} 字，模型返回 {len(raw_chars)} 个 char），"
            "拒绝用均分伪造时间",
            {"segmentId": seg.id, "chars": total, "rawChars": len(raw_chars)},
        )

    _interpolate_gaps(spans, seg_start, seg_end)
    _fit_spans(spans, seg_start, seg_end)

    words: list[AlignedWord] = []
    for ch, span, score, flag in zip(chars, spans, scores, estimated):
        assert span is not None
        words.append(
            AlignedWord(
                t=ch,
                seg_id=seg.id,
                start_sample=span[0],
                end_sample=span[1],
                score=score,
                estimated=flag,
            )
        )

    hit_rate = measured / total if total else 0.0
    mean_score = float(np.mean(scores)) if scores else 0.0
    seg_warnings: list[str] = []
    if hit_rate < 0.5:
        seg_warnings.append("LOW_HIT_RATE")
    if total > 32:
        seg_warnings.append("SEGMENT_TOO_LONG")

    lead_offset_ms = (
        sample_to_ms(measured_first_start - seg_start, sr) if measured_first_start is not None else None
    )
    tail_offset_ms = (
        sample_to_ms(seg_end - measured_last_end, sr) if measured_last_end is not None else None
    )
    if lead_offset_ms is not None and lead_offset_ms > 300:
        seg_warnings.append("LEAD_SILENCE")
    if tail_offset_ms is not None and tail_offset_ms > 300:
        seg_warnings.append("TAIL_SILENCE")

    report: dict[str, Any] = {
        "id": seg.id,
        "text": seg.text,
        "spokenChars": total,
        "window": {
            "startMs": sample_to_ms(win_start, sr),
            "endMs": sample_to_ms(win_end, sr),
            "startSample": win_start,
            "endSample": win_end,
            "padMs": pad_ms,
        },
        "segment": {
            "startMs": seg.start_ms_at(sr),
            "endMs": seg.end_ms_at(sr),
            "startSample": seg_start,
            "endSample": seg_end,
        },
        "words": total,
        "measured": measured,
        "estimated": total - measured,
        "hitRate": round(hit_rate, 4),
        "meanScore": round(mean_score, 4),
        "minScore": round(min(scores), 4) if scores else 0.0,
        "leadOffsetMs": lead_offset_ms,
        "tailOffsetMs": tail_offset_ms,
        "rawChars": len(raw_chars),
        "elapsedMs": int((time.perf_counter() - t0) * 1000),
        "warnings": seg_warnings,
    }
    return words, report


def _global_monotonic(words: list[AlignedWord]) -> int:
    """全轨单调修正（正常情况下是 no-op；有调整会写进 report）。"""
    adjustments = 0
    previous_end = -1
    for word in words:
        if word.start_sample < previous_end:
            word.start_sample = previous_end
            adjustments += 1
        if word.end_sample <= word.start_sample:
            word.end_sample = word.start_sample + 1
            adjustments += 1
        previous_end = word.end_sample
    return adjustments


def align_request(payload: Any, manager: AlignModelManager | None = None) -> AlignResult:
    request = parse_request(payload)
    clip = load_wav(request.wav_path)
    validate_against_audio(request, clip)

    manager = manager or AlignModelManager(language=request.language)
    loaded = manager.get()  # 模型不可用 → 这里抛，绝不产出假时间

    t0 = time.perf_counter()
    words: list[AlignedWord] = []
    reports: list[dict[str, Any]] = []
    errors: list[dict[str, Any]] = []
    warnings: list[dict[str, Any]] = []
    ok_segments: list[SegmentRequest] = []
    failed_segment_ids: list[str] = []

    for seg in request.segments:
        try:
            seg_words, report = _align_segment(clip, seg, loaded, request.pad_ms, request.min_score)
        except AlignError as exc:
            failed_segment_ids.append(seg.id)
            errors.append({"segmentId": seg.id, **exc.to_dict()})
            reports.append(
                {
                    "id": seg.id,
                    "text": seg.text,
                    "spokenChars": len(seg.spoken),
                    "words": 0,
                    "measured": 0,
                    "estimated": 0,
                    "hitRate": 0.0,
                    "failed": True,
                    "errorCode": exc.code.value,
                    "error": exc.message,
                }
            )
            continue
        ok_segments.append(seg)
        words.extend(seg_words)
        reports.append(report)
        for code in report.get("warnings", []):
            warnings.append({"segmentId": seg.id, "code": code})

    if not words:
        raise AlignError(
            ErrorCode.ALL_SEGMENTS_FAILED,
            "所有段都对齐失败，没有产出任何词（不伪造时间）",
            {"segments": errors},
        )

    global_adjustments = _global_monotonic(words)

    expected = sum(len(seg.spoken) for seg in ok_segments)
    monotonic = all(
        words[i].start_sample >= words[i - 1].end_sample for i in range(1, len(words))
    )
    coverage = len(words) == expected
    first_at_start = words[0].start_sample == ok_segments[0].start_at(clip.sample_rate)
    last_at_end = words[-1].end_sample == ok_segments[-1].end_at(clip.sample_rate)

    checks = {
        "wordsMonotonic": monotonic,
        "coverageComplete": coverage,
        "expectedWords": expected,
        "actualWords": len(words),
        "firstWordAtSegmentStart": first_at_start,
        "lastWordAtSegmentEnd": last_at_end,
        "globalAdjustments": global_adjustments,
        # spec 要求每个段都有词；partial=true 时这组字段告诉调用方能不能写 spec。
        "segmentsComplete": not failed_segment_ids,
        "requestedSegments": len(request.segments),
        "failedSegments": failed_segment_ids,
    }
    if not monotonic:
        raise AlignError(
            ErrorCode.MONOTONIC_FIX_FAILED,
            "全轨单调修正后仍有重叠（不输出坏数据）",
            checks,
        )
    if not coverage:
        raise AlignError(
            ErrorCode.INTERNAL,
            "词数与原稿字数不一致（对齐器 bug，不输出坏数据）",
            checks,
        )

    return AlignResult(
        wav_path=str(request.wav_path),
        sample_rate=clip.sample_rate,
        duration_samples=clip.n_samples,
        model=loaded.model_name,
        device="cpu",
        elapsed_ms=int((time.perf_counter() - t0) * 1000),
        words=[word.to_dict() for word in words],
        segments=reports,
        warnings=warnings,
        errors=errors,
        checks=checks,
        partial=bool(errors),
    )


def iter_words(result: AlignResult) -> Iterable[dict[str, Any]]:
    return iter(result.words)
