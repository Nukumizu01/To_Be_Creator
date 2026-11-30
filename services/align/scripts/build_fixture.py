"""从真实参考音频拼出验收素材（不进 git，写到 services/align/out/）。

  python -m scripts.build_fixture            # 3 段验收轨 + 90s 性能轨

源目录默认 D:\\Soft\\GPT-SoVITS\\流萤\\参考音频；文件名（去扩展名）就是文本。
只读取源 wav，绝不写回 GPT-SoVITS 目录。
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path

import numpy as np
import soundfile as sf

HERE = Path(__file__).resolve().parents[1]
OUT = HERE / "out"
TARGET_SR = 32000

PAUSE_MS = {"。": 600, "！": 600, "？": 450, "；": 350, "：": 200, "，": 180, "、": 150}
DEFAULT_PAUSE_MS = 300


def _resample(wave: np.ndarray, src_sr: int, dst_sr: int) -> np.ndarray:
    if src_sr == dst_sr:
        return wave.astype(np.float32)
    import torch
    import torchaudio

    t = torch.from_numpy(np.ascontiguousarray(wave, dtype=np.float32))
    out = torchaudio.functional.resample(t, src_sr, dst_sr)
    return out.numpy().astype(np.float32)


def _pause_samples(text: str, sr: int) -> int:
    tail = text.rstrip()[-1:] if text.strip() else ""
    return round(sr * PAUSE_MS.get(tail, DEFAULT_PAUSE_MS) / 1000)


def load_sources(src_dir: Path) -> list[tuple[str, Path, np.ndarray, int]]:
    files = sorted(p for p in src_dir.glob("*.wav"))
    if not files:
        raise SystemExit(f"没有 wav：{src_dir}")
    out = []
    for path in files:
        wav, sr = sf.read(str(path), dtype="float32", always_2d=True)
        out.append((path.stem.strip(), path, wav.mean(axis=1, dtype=np.float32), sr))
    return out


def build_track(sources, names: list[str], out_wav: Path) -> dict:
    chunks: list[np.ndarray] = []
    segments: list[dict] = []
    cursor = 0
    by_name = {name: (path, wav, sr) for name, path, wav, sr in sources}
    for index, name in enumerate(names):
        _text, path, wav, sr = (name, *by_name[name])
        mono = _resample(wav, sr, TARGET_SR)
        start = cursor
        end = start + len(mono)
        segments.append(
            {
                "id": f"s{index + 1:03d}",
                "text": name,
                "startMs": round(start * 1000 / TARGET_SR),
                "endMs": round(end * 1000 / TARGET_SR),
                "startSample": start,
                "endSample": end,
                "sourceWav": str(path),
            }
        )
        chunks.append(mono)
        cursor = end
        if index != len(names) - 1:
            silence = np.zeros(_pause_samples(name, TARGET_SR), dtype=np.float32)
            chunks.append(silence)
            cursor += len(silence)

    track = np.concatenate(chunks).astype(np.float32)
    out_wav.parent.mkdir(parents=True, exist_ok=True)
    sf.write(str(out_wav), track, TARGET_SR, subtype="PCM_16")
    return {
        "wavPath": str(out_wav),
        "sampleRate": TARGET_SR,
        "durationSamples": int(len(track)),
        "durationMs": round(len(track) * 1000 / TARGET_SR),
        "segments": segments,
    }


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--src", default=r"D:\Soft\GPT-SoVITS\流萤\参考音频")
    parser.add_argument("--seconds", type=float, default=90.0)
    args = parser.parse_args()

    sources = load_sources(Path(args.src))
    print(f"sources: {len(sources)} wav")

    # 1) 3 段真实音频（验收：命中率 / 单调 / 覆盖）
    first3 = [s[0] for s in sources[:3]]
    meta3 = build_track(sources, first3, OUT / "acceptance_3seg.wav")
    (OUT / "acceptance_3seg.segments.json").write_text(
        json.dumps(meta3, ensure_ascii=False, indent=2), encoding="utf-8"
    )

    # 2) 90s 性能轨：循环全部源音频
    lengths = {
        name: len(_resample(wav, sr, TARGET_SR)) for name, _path, wav, sr in sources
    }
    names: list[str] = []
    total = 0
    i = 0
    while total < args.seconds * TARGET_SR:
        name = sources[i % len(sources)][0]
        names.append(name)
        total += lengths[name] + round(TARGET_SR * DEFAULT_PAUSE_MS / 1000)
        i += 1
    meta90 = build_track(sources, names, OUT / "acceptance_90s.wav")
    (OUT / "acceptance_90s.segments.json").write_text(
        json.dumps(meta90, ensure_ascii=False, indent=2), encoding="utf-8"
    )

    print(f"3seg : {meta3['durationMs']}ms / {len(meta3['segments'])} seg -> {meta3['wavPath']}")
    print(f"90s  : {meta90['durationMs']}ms / {len(meta90['segments'])} seg -> {meta90['wavPath']}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
