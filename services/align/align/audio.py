"""WAV 读取（soundfile）。本机没有 ffmpeg，所以不走 whisperx.load_audio。

**只读**：soundfile 只打开读取，绝不改写、重采样落盘或生成新音频；
输出只回显 wav 的采样率/采样点数，资产写入属于拼接器。
"""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

import numpy as np

from .errors import AlignError, ErrorCode


@dataclass(frozen=True)
class AudioClip:
    samples: np.ndarray  # float32 mono, 原始采样率
    sample_rate: int

    @property
    def n_samples(self) -> int:
        return int(self.samples.shape[0])

    @property
    def duration_ms(self) -> int:
        from .timing import sample_to_ms

        return sample_to_ms(self.n_samples, self.sample_rate)


def load_wav(wav_path: str) -> AudioClip:
    path = Path(wav_path).expanduser()
    if not path.is_file():
        raise AlignError(
            ErrorCode.WAV_NOT_FOUND,
            f"找不到 wav 文件：{path}",
            {"wavPath": str(path)},
        )
    try:
        import soundfile as sf

        data, sample_rate = sf.read(str(path), dtype="float32", always_2d=True)
    except Exception as exc:  # noqa: BLE001 - 统一转成错误码
        raise AlignError(
            ErrorCode.AUDIO_UNREADABLE,
            f"无法读取 wav（需要 PCM/float wav）：{path}",
            {"wavPath": str(path), "reason": f"{type(exc).__name__}: {exc}"},
        ) from exc

    if data.shape[0] == 0:
        raise AlignError(
            ErrorCode.AUDIO_UNREADABLE,
            f"wav 是空文件：{path}",
            {"wavPath": str(path)},
        )

    # 多声道取均值（本管线是单声道；这里只做兜底，不改动输入文件）
    mono = data.mean(axis=1, dtype=np.float32) if data.shape[1] > 1 else data[:, 0]
    mono = np.ascontiguousarray(mono, dtype=np.float32)

    return AudioClip(samples=mono, sample_rate=int(sample_rate))
