"""错误码：降级时只报错，不伪造时间。"""

from __future__ import annotations

from dataclasses import dataclass, field
from enum import Enum
from typing import Any


class ErrorCode(str, Enum):
    # 请求 / 输入
    BAD_REQUEST = "BAD_REQUEST"
    WAV_NOT_FOUND = "WAV_NOT_FOUND"
    AUDIO_UNREADABLE = "AUDIO_UNREADABLE"
    SEGMENT_BAD = "SEGMENT_BAD"
    SEGMENT_OUT_OF_RANGE = "SEGMENT_OUT_OF_RANGE"
    SEGMENT_OVERLAP = "SEGMENT_OVERLAP"
    SEGMENT_EMPTY_TEXT = "SEGMENT_EMPTY_TEXT"

    # 模型 / 推理
    ALIGN_MODEL_UNAVAILABLE = "ALIGN_MODEL_UNAVAILABLE"
    ALIGN_MODEL_LOAD_FAILED = "ALIGN_MODEL_LOAD_FAILED"
    ALIGN_INFERENCE_FAILED = "ALIGN_INFERENCE_FAILED"
    SEGMENT_ALIGN_EMPTY = "SEGMENT_ALIGN_EMPTY"

    # 输出不变量
    MONOTONIC_FIX_FAILED = "MONOTONIC_FIX_FAILED"
    ALL_SEGMENTS_FAILED = "ALL_SEGMENTS_FAILED"
    INTERNAL = "INTERNAL"


HTTP_STATUS: dict[ErrorCode, int] = {
    ErrorCode.BAD_REQUEST: 400,
    ErrorCode.WAV_NOT_FOUND: 404,
    ErrorCode.AUDIO_UNREADABLE: 422,
    ErrorCode.SEGMENT_BAD: 400,
    ErrorCode.SEGMENT_OUT_OF_RANGE: 422,
    ErrorCode.SEGMENT_OVERLAP: 422,
    ErrorCode.SEGMENT_EMPTY_TEXT: 422,
    ErrorCode.ALIGN_MODEL_UNAVAILABLE: 503,
    ErrorCode.ALIGN_MODEL_LOAD_FAILED: 503,
    ErrorCode.ALIGN_INFERENCE_FAILED: 500,
    ErrorCode.SEGMENT_ALIGN_EMPTY: 422,
    ErrorCode.MONOTONIC_FIX_FAILED: 500,
    ErrorCode.ALL_SEGMENTS_FAILED: 422,
    ErrorCode.INTERNAL: 500,
}


@dataclass
class AlignError(Exception):
    code: ErrorCode
    message: str
    detail: dict[str, Any] = field(default_factory=dict)

    def __post_init__(self) -> None:
        super().__init__(f"{self.code.value}: {self.message}")

    @property
    def http_status(self) -> int:
        return HTTP_STATUS.get(self.code, 500)

    def to_dict(self) -> dict[str, Any]:
        out: dict[str, Any] = {"code": self.code.value, "message": self.message}
        if self.detail:
            out["detail"] = self.detail
        return out
