"""纯逻辑单测：不加载模型、不依赖音频。"""

from __future__ import annotations

import random

import pytest

from align.aligner import _fit_spans, _interpolate_gaps, _map_chars, parse_request, validate_against_audio
from align.audio import AudioClip
from align.errors import AlignError, ErrorCode
from align.text import spoken_text
from align.timing import ms_to_sample, sample_to_ms


def test_spoken_text_matches_spec_rules() -> None:
    # 与 packages/spec/src/invariants.ts 的 spokenText 同规则
    assert spoken_text("今天天气不错。") == "今天天气不错"
    assert spoken_text("人们为何选择沉睡？我想。") == "人们为何选择沉睡我想"
    assert spoken_text("  你 好  ") == "你好"
    assert spoken_text("（旁白）AI，2026！") == "旁白AI2026"
    assert spoken_text("…—–－-·．「」『』“”‘’（）《》【】〈〉()[]\"'") == ""
    assert spoken_text("～波浪") == "～波浪"  # '～' 不在 spec 的 NON_SPOKEN 里


def test_ms_sample_roundtrip() -> None:
    sr = 32000
    for ms in (0, 1, 31, 60, 999, 1234, 98_660):
        s = ms_to_sample(ms, sr)
        assert ms_to_sample(ms, sr) == s
        assert abs(sample_to_ms(s, sr) - ms) <= 1


def test_fit_spans_random_monotonic() -> None:
    rng = random.Random(7)
    for _ in range(300):
        lo = 10_000
        hi = lo + rng.randint(5, 5000)
        n = rng.randint(1, min(30, hi - lo))
        spans = []
        for _i in range(n):
            s = rng.randint(lo - 200, hi + 200)
            e = s + rng.randint(-10, 500)
            spans.append([s, e])

        _interpolate_gaps(spans, lo, hi)
        _fit_spans(spans, lo, hi)

        assert spans[0][0] == lo
        assert spans[-1][1] == hi
        previous_end = lo
        for s, e in spans:
            assert e > s, (s, e)
            assert s >= previous_end
            assert lo <= s and e <= hi
            previous_end = e


def test_interpolate_fills_whole_segment() -> None:
    lo, hi = 32000, 64000
    spans: list[list[int] | None] = [None, None, None]
    _interpolate_gaps(spans, lo, hi)
    assert all(span is not None for span in spans)
    assert spans[0][0] == lo
    assert spans[-1][1] == hi
    assert spans[0][1] == spans[1][0]


def test_interpolate_between_anchors() -> None:
    spans: list[list[int] | None] = [[1000, 2000], None, None, [5000, 6000]]
    _interpolate_gaps(spans, 0, 10_000)
    assert spans[0] == [1000, 2000]
    assert spans[1][0] == 2000
    assert spans[2][1] == 5000
    assert spans[3] == [5000, 6000]


def test_map_chars_lcs_with_missing_and_extra() -> None:
    text = list("今天天气不错")
    raw = [
        ("今", 0.0, 0.2, 0.9),
        ("天", 0.2, 0.4, 0.9),
        ("，", None, None, None),  # 模型多出来的标点
        ("天", 0.4, 0.6, 0.8),
        ("气", 0.6, 0.8, 0.7),
        ("不", 0.8, 1.0, 0.6),
        ("错", 1.0, 1.2, 0.9),
    ]
    mapped = _map_chars(text, raw)
    assert [m[0] if m else None for m in mapped] == ["今", "天", "天", "气", "不", "错"]


def test_fit_spans_rejects_impossible() -> None:
    with pytest.raises(Exception):
        _fit_spans([[0, 1]] * 10, 0, 5)


def _clip(seconds: float = 10.0) -> AudioClip:
    import numpy as np

    return AudioClip(samples=np.zeros(int(32000 * seconds), dtype=np.float32), sample_rate=32000)


def test_parse_accepts_ms_only() -> None:
    req = parse_request(
        {
            "wavPath": "x.wav",
            "segments": [{"id": "s001", "text": "你好。", "startMs": 0, "endMs": 1000}],
        }
    )
    assert req.segments[0].start_at(32000) == 0
    assert req.segments[0].end_at(32000) == 32000
    assert req.segments[0].spoken == "你好"


def test_parse_accepts_sample_only() -> None:
    """spec/TTS 账本只有采样点，没有毫秒；这就是主路径。"""
    req = parse_request(
        {
            "wavPath": "x.wav",
            "segments": [{"id": "s001", "text": "你好。", "startSample": 1000, "endSample": 33000}],
        }
    )
    validate_against_audio(req, _clip())
    seg = req.segments[0]
    assert seg.start_at(32000) == 1000
    assert seg.end_at(32000) == 33000
    assert seg.start_ms_at(32000) == 31
    assert seg.end_ms_at(32000) == 1031


def test_parse_accepts_four_digit_segment_id() -> None:
    """与 packages/spec 的 SEGMENT_ID_PATTERN（s\\d{3,4}）保持一致。"""
    req = parse_request(
        {
            "wavPath": "x.wav",
            "segments": [{"id": "s1000", "text": "你好", "startMs": 0, "endMs": 1000}],
        }
    )
    assert req.segments[0].id == "s1000"


def test_parse_requires_some_time() -> None:
    with pytest.raises(AlignError) as exc:
        parse_request({"wavPath": "x.wav", "segments": [{"id": "s001", "text": "你好"}]})
    assert exc.value.code == ErrorCode.SEGMENT_BAD


def test_validate_rejects_sample_overlap_without_ms() -> None:
    """只给采样点时，parse 阶段没有 ms 可比，重叠必须由 validate 兜住。"""
    req = parse_request(
        {
            "wavPath": "x.wav",
            "segments": [
                {"id": "s001", "text": "你好", "startSample": 0, "endSample": 32000},
                {"id": "s002", "text": "再见", "startSample": 31000, "endSample": 63000},
            ],
        }
    )
    with pytest.raises(AlignError) as exc:
        validate_against_audio(req, _clip())
    assert exc.value.code == ErrorCode.SEGMENT_OVERLAP


def test_parse_accepts_exact_samples() -> None:
    req = parse_request(
        {
            "wavPath": "x.wav",
            "segments": [
                {
                    "id": "s001",
                    "text": "你好。",
                    "startMs": 31,
                    "endMs": 1031,
                    "startSample": 1000,
                    "endSample": 33000,
                }
            ],
        }
    )
    validate_against_audio(req, _clip())
    assert req.segments[0].start_at(32000) == 1000


def test_parse_rejects_inconsistent_samples() -> None:
    req = parse_request(
        {
            "wavPath": "x.wav",
            "segments": [
                {
                    "id": "s001",
                    "text": "你好。",
                    "startMs": 500,
                    "endMs": 1500,
                    "startSample": 90000,
                    "endSample": 100000,
                }
            ],
        }
    )
    with pytest.raises(AlignError) as exc:
        validate_against_audio(req, _clip(60.0))
    assert exc.value.code == ErrorCode.SEGMENT_BAD


def test_parse_rejects_overlap_and_empty_text() -> None:
    with pytest.raises(AlignError):
        parse_request(
            {
                "wavPath": "x.wav",
                "segments": [
                    {"id": "s001", "text": "你好", "startMs": 0, "endMs": 1000},
                    {"id": "s002", "text": "再见", "startMs": 500, "endMs": 1500},
                ],
            }
        )
    with pytest.raises(AlignError) as exc:
        parse_request(
            {
                "wavPath": "x.wav",
                "segments": [{"id": "s001", "text": "，。！", "startMs": 0, "endMs": 1000}],
            }
        )
    assert exc.value.code == ErrorCode.SEGMENT_EMPTY_TEXT


def _fake_model_manager() -> object:
    from align.model import LoadedModel

    class FakeManager:
        def get(self) -> LoadedModel:
            return LoadedModel(model=None, metadata={}, model_name="fake", load_ms=0)

    return FakeManager()


def test_partial_marks_segments_incomplete(monkeypatch: pytest.MonkeyPatch) -> None:
    """partial=true 时必须告诉调用方「不能写 spec」，不能只看 coverageComplete。"""
    import numpy as np

    from align import aligner as aligner_mod

    clip = AudioClip(samples=np.zeros(32000 * 3, dtype=np.float32), sample_rate=32000)
    monkeypatch.setattr(aligner_mod, "load_wav", lambda _path: clip)

    def fake_run(_wave16, text, _loaded, segment_id):  # type: ignore[no-untyped-def]
        if segment_id == "s002":
            raise AlignError(ErrorCode.SEGMENT_ALIGN_EMPTY, "fake empty")
        return [
            {"char": ch, "start": index * 0.1, "end": (index + 1) * 0.1, "score": 0.9}
            for index, ch in enumerate(text)
        ]

    monkeypatch.setattr(aligner_mod, "_run_whisperx", fake_run)
    payload = {
        "wavPath": "x.wav",
        "segments": [
            {"id": "s001", "text": "你好", "startMs": 0, "endMs": 1000},
            {"id": "s002", "text": "再见", "startMs": 1000, "endMs": 2000},
            {"id": "s003", "text": "走吧", "startMs": 2000, "endMs": 3000},
        ],
    }

    result = aligner_mod.align_request(payload, manager=_fake_model_manager())
    assert result.partial is True
    assert result.checks["segmentsComplete"] is False
    assert result.checks["failedSegments"] == ["s002"]
    assert result.checks["requestedSegments"] == 3

    monkeypatch.setattr(
        aligner_mod,
        "_run_whisperx",
        lambda wave16, text, loaded, _segment_id: fake_run(wave16, text, loaded, "s001"),
    )
    clean = aligner_mod.align_request(payload, manager=_fake_model_manager())
    assert clean.partial is False
    assert clean.checks["segmentsComplete"] is True
    assert clean.checks["failedSegments"] == []


def test_single_char_segment_uses_segment_bounds(monkeypatch: pytest.MonkeyPatch) -> None:
    """单字段（如「橙、」）没有句内分配问题：整段边界就是该字边界。"""
    import numpy as np

    from align import aligner as aligner_mod

    clip = AudioClip(samples=np.zeros(32000, dtype=np.float32), sample_rate=32000)
    monkeypatch.setattr(aligner_mod, "_run_whisperx", lambda *_args, **_kwargs: [])
    seg = aligner_mod.SegmentRequest(
        id="s001",
        text="橙、",
        start_sample=0,
        end_sample=13043,
    )
    words, report = aligner_mod._align_segment(clip, seg, object(), 60, 0.5)  # type: ignore[arg-type]
    assert len(words) == 1
    assert words[0].t == "橙"
    assert words[0].start_sample == 0
    assert words[0].end_sample == 13043
    assert words[0].estimated is True
    assert report["estimated"] == 1


def test_model_unavailable_reports_code(monkeypatch: pytest.MonkeyPatch) -> None:
    import builtins

    from align.model import AlignModelManager

    real_import = builtins.__import__

    def fake_import(name: str, *args: object, **kwargs: object):  # type: ignore[no-untyped-def]
        if name == "whisperx":
            raise ImportError("simulated: whisperx missing")
        return real_import(name, *args, **kwargs)

    monkeypatch.setattr(builtins, "__import__", fake_import)
    manager = AlignModelManager()
    with pytest.raises(AlignError) as exc:
        manager.get()
    assert exc.value.code == ErrorCode.ALIGN_MODEL_UNAVAILABLE
    assert "没有产出任何时间" in exc.value.message
