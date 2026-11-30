"""services/align — WhisperX 强制对齐 sidecar（CPU）。

对外契约（二选一，见 README）：
  * HTTP: POST /align
  * CLI : python -m align.cli  (stdin/stdout JSON)

核心保证：
  - 逐段对齐，窗口 [start-60ms, end+60ms]，误差不跨段
  - whisperx return_char_alignments=True
  - score < 0.5 标 estimated，用相邻实测插值
  - 全局单调修正 + 每段命中率报告
  - 模型不可用时报明确错误码，不伪造时间
"""

from .aligner import align_request, AlignResult
from .errors import AlignError, ErrorCode

__all__ = ["align_request", "AlignResult", "AlignError", "ErrorCode"]
__version__ = "0.1.0"
