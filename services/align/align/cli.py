"""CLI sidecar：stdin/stdout JSON，等价于 POST /align。

  # 契约模式（Node 直接 spawn，无需常驻服务）
  python -m align.cli < request.json > response.json

  # 便捷模式
  python -m align.cli --wav voice.wav --segments segments.json --out align.json --report align.report.json

退出码：0 成功 / 1 部分段失败（partial）/ 2 致命错误（无 words）。
错误对象永远在 stdout：{"ok": false, "error": {"code", "message", "detail"}}。
"""

from __future__ import annotations

import argparse
import json
import logging
import sys
from pathlib import Path
from typing import Any

from .aligner import align_request
from .errors import AlignError, ErrorCode
from .model import AlignModelManager


def _read_json_file(path: str) -> Any:
    return json.loads(Path(path).expanduser().read_text(encoding="utf-8"))


def _build_request(args: argparse.Namespace) -> dict[str, Any]:
    if not args.wav:
        raise AlignError(ErrorCode.BAD_REQUEST, "缺少 --wav（或改用 stdin 传完整 JSON）")
    segments = _read_json_file(args.segments) if args.segments else None
    if segments is None:
        raise AlignError(ErrorCode.BAD_REQUEST, "缺少 --segments")
    if isinstance(segments, dict):
        segments = segments.get("segments")
    if not isinstance(segments, list):
        raise AlignError(ErrorCode.BAD_REQUEST, "--segments 必须是数组，或 {\"segments\": [...]}")
    payload: dict[str, Any] = {"wavPath": args.wav, "segments": segments}
    if args.language:
        payload["language"] = args.language
    if args.pad_ms is not None:
        payload["windowPadMs"] = args.pad_ms
    if args.min_score is not None:
        payload["minScore"] = args.min_score
    return payload


def _write_json(payload: Any, out: str | None) -> None:
    text = json.dumps(payload, ensure_ascii=False, indent=2)
    if out and out != "-":
        path = Path(out).expanduser()
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text, encoding="utf-8")
        print(f"wrote {path}", file=sys.stderr)
    else:
        sys.stdout.write(text + "\n")


def main(argv: list[str] | None = None) -> int:
    for stream in (sys.stdin, sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8")  # type: ignore[attr-defined]
        except Exception:  # noqa: BLE001
            pass

    parser = argparse.ArgumentParser(description="services/align CLI（stdin/stdout JSON）")
    parser.add_argument("--wav", default=None, help="整轨 wav 路径")
    parser.add_argument("--segments", default=None, help="segments JSON（数组或 {segments:[...]}）")
    parser.add_argument("--out", default="-", help="words 输出文件，'-' 表示 stdout（默认）")
    parser.add_argument("--report", default=None, help="align.report.json 输出路径")
    parser.add_argument("--language", default="zh")
    parser.add_argument("--model", default=None, help="覆盖 WhisperX align 模型名")
    parser.add_argument("--pad-ms", type=int, default=None, dest="pad_ms")
    parser.add_argument("--min-score", type=float, default=None, dest="min_score")
    args = parser.parse_args(argv)

    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s %(message)s", stream=sys.stderr)

    try:
        payload = _build_request(args) if args.wav else json.load(sys.stdin)
        manager = AlignModelManager(language=args.language, model_name=args.model)
        result = align_request(payload, manager=manager)
    except AlignError as exc:
        _write_json({"ok": False, "error": exc.to_dict()}, args.out)
        return 2
    except json.JSONDecodeError as exc:
        err = AlignError(ErrorCode.BAD_REQUEST, f"stdin 不是合法 JSON：{exc}")
        _write_json({"ok": False, "error": err.to_dict()}, args.out)
        return 2
    except Exception as exc:  # noqa: BLE001
        err = AlignError(ErrorCode.INTERNAL, f"未预期异常：{type(exc).__name__}: {exc}")
        _write_json({"ok": False, "error": err.to_dict()}, args.out)
        return 2

    _write_json(result.to_dict(), args.out)

    if args.report:
        path = Path(args.report).expanduser()
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(
            json.dumps(result.to_report(), ensure_ascii=False, indent=2),
            encoding="utf-8",
        )
        print(f"wrote {path}", file=sys.stderr)

    return 1 if result.partial else 0


if __name__ == "__main__":
    raise SystemExit(main())
