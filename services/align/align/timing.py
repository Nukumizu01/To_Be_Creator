"""整数采样点 <-> 毫秒（毫秒是派生量，采样点是真相）。"""

from __future__ import annotations

import math


def round_half_up(value: float) -> int:
    """与 TS 的 roundDiv / Math.round 同语义（.5 向上，不用 banker's rounding）。"""
    return int(math.floor(value + 0.5))


def ms_to_sample(ms: int | float, sample_rate: int) -> int:
    """接口边界用：毫秒 → 采样点（TTS 账本给的是毫秒时只做一次换算）。"""
    return round_half_up(float(ms) * sample_rate / 1000.0)


def sample_to_ms(sample: int | float, sample_rate: int) -> int:
    """输出/报告用：采样点 → 毫秒（派生量，绝不拿它再反算采样点）。"""
    return round_half_up(float(sample) * 1000.0 / sample_rate)
