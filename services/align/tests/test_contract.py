"""契约守卫：冻结的输入/输出字段，以及「只读 wav、只回显采样点」。

这些测试不加载模型：用假 manager + 假 whisperx 通道跑完整 align_request。
"""

from __future__ import annotations

import hashlib
import json
from pathlib import Path
from typing import Any

import numpy as np
import pytest

from align import aligner as aligner_mod
from align.audio import AudioClip
from align.model import LoadedModel
from align.text import spoken_text

ROOT = Path(__file__).resolve().parents[1]
FIXTURES = ROOT / "fixtures"

WORD_KEYS = {"t", "segId", "startSample", "endSample", "score", "estimated"}
FORBIDDEN_KEYS = {"asset", "assetId", "startFrame", "durationInFrames", "fps", "frames"}


def _fake_manager() -> object:
    class FakeManager:
        def get(self) -> LoadedModel:
            return LoadedModel(model=None, metadata={}, model_name="fake", load_ms=0)

    return FakeManager()


def _fake_chars(_wave16: np.ndarray, text: str, _loaded: LoadedModel, _segment_id: str) -> list[dict[str, Any]]:
    return [
        {"char": ch, "start": index * 0.1, "end": (index + 1) * 0.1, "score": 0.9}
        for index, ch in enumerate(text)
    ]


def test_fixtures_freeze_contract() -> None:
    """fixtures/ 是冻结样例：请求能解析，响应字段与 spec.Word 一一对应。"""
    request = json.loads((FIXTURES / "request.sample.json").read_text(encoding="utf-8"))
    response = json.loads((FIXTURES / "response.sample.json").read_text(encoding="utf-8"))

    parsed = aligner_mod.parse_request(request)
    assert len(parsed.segments) == 1
    segment = parsed.segments[0]
    assert segment.id == "s001"

    clip = AudioClip(
        samples=np.zeros(parsed.segments[0].end_at(32000), dtype=np.float32),
        sample_rate=32000,
    )
    aligner_mod.validate_against_audio(parsed, clip)

    assert response["ok"] is True
    assert response["sampleRate"] == 32000
    assert response["durationSamples"] == 64000
    assert response["durationMs"] == 2000

    words = response["words"]
    assert words, "样例必须至少有一个词"
    for word in words:
        assert set(word) == WORD_KEYS
        assert word["segId"] == segment.id
        assert 0 <= word["score"] <= 1
        assert isinstance(word["estimated"], bool)

    assert "".join(word["t"] for word in words) == spoken_text(segment.text)
    assert words[0]["startSample"] == segment.start_at(32000)
    assert words[-1]["endSample"] == segment.end_at(32000)
    assert all(words[i]["startSample"] >= words[i - 1]["endSample"] for i in range(1, len(words)))
    assert all(
        segment.start_at(32000) <= word["startSample"] < word["endSample"] <= segment.end_at(32000)
        for word in words
    )

    checks = response["checks"]
    for key in (
        "wordsMonotonic",
        "coverageComplete",
        "expectedWords",
        "actualWords",
        "firstWordAtSegmentStart",
        "lastWordAtSegmentEnd",
        "globalAdjustments",
        "segmentsComplete",
        "requestedSegments",
        "failedSegments",
    ):
        assert key in checks
    assert response["partial"] is False
    assert checks["segmentsComplete"] is True
    assert checks["expectedWords"] == checks["actualWords"] == len(words)

    # to_report() 的样例：不含 words、wavPath 必须是相对路径（禁止把本机绝对路径入库）
    report = json.loads((FIXTURES / "align.report.sample.json").read_text(encoding="utf-8"))
    assert "words" not in report
    assert not Path(report["wavPath"]).is_absolute()
    assert report["ok"] is True
    assert report["partial"] is False
    assert report["sampleRate"] == 32000
    assert report["durationSamples"] == 64000
    assert report["checks"]["segmentsComplete"] is True
    assert report["segments"][0]["id"] == "s001"
    assert report["segments"][0]["segment"]["endSample"] == 64000


def test_align_reads_wav_and_only_echoes_samples(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """整轨 wav 只读；响应只回显采样点，不产帧号/资产。"""
    import soundfile as sf

    wav = tmp_path / "voice.wav"
    samples = np.zeros(64000, dtype=np.float32)
    samples[1000:2000] = 0.1
    sf.write(str(wav), samples, 32000, subtype="PCM_16")
    before_hash = hashlib.sha256(wav.read_bytes()).hexdigest()
    before_entries = sorted(path.name for path in tmp_path.iterdir())

    monkeypatch.setattr(aligner_mod, "_run_whisperx", _fake_chars)
    payload = {
        "wavPath": str(wav),
        "segments": [{"id": "s001", "text": "你好。", "startSample": 0, "endSample": 64000}],
    }
    result = aligner_mod.align_request(payload, manager=_fake_manager())
    body = result.to_dict()

    # 1) wav 没被改动，也没有多出任何文件（没写 report 就不该落盘）
    assert hashlib.sha256(wav.read_bytes()).hexdigest() == before_hash
    assert sorted(path.name for path in tmp_path.iterdir()) == before_entries

    # 2) 只回显采样点：sampleRate/durationSamples 来自 wav，不派生帧、不带资产
    assert body["sampleRate"] == 32000
    assert body["durationSamples"] == 64000
    assert body["durationMs"] == 2000

    def keys_of(value: Any) -> set[str]:
        found: set[str] = set()
        if isinstance(value, dict):
            found.update(str(key) for key in value)
            for child in value.values():
                found |= keys_of(child)
        elif isinstance(value, list):
            for child in value:
                found |= keys_of(child)
        return found

    assert not (keys_of(body) & FORBIDDEN_KEYS)
    assert all(set(word) == WORD_KEYS for word in body["words"])
    assert body["words"][0]["startSample"] == 0
    assert body["words"][-1]["endSample"] == 64000
