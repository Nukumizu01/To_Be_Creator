"""HTTP sidecar：POST /align。

启动：
  python -m align.server --port 8787            # 懒加载模型（首个请求约 5–15s）
  python -m align.server --port 8787 --warmup   # 启动时就加载 / 下载模型

契约（详见 README）：
  POST /align
  { "wavPath": "...", "segments": [{"id":"s001","text":"...","startMs":0,"endMs":1200}] }
  →  200 {"ok":true,"words":[{t,segId,startSample,endSample,score,estimated}], ...}

错误一律 {"ok":false,"error":{"code":"...","message":"...","detail":{...}}}，
模型不可用返回 503 + ALIGN_MODEL_UNAVAILABLE，words 一定为空。
"""

from __future__ import annotations

import argparse
import json
import logging
import sys
import threading
from pathlib import Path
from typing import Any

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse

from .aligner import align_request
from .errors import AlignError, ErrorCode
from .model import AlignModelManager

log = logging.getLogger("align.server")

_LOCK = threading.Lock()  # whisperx 模型不保证线程安全，串行推理


def create_app(manager: AlignModelManager | None = None) -> FastAPI:
    app = FastAPI(title="services/align", version="0.1.0")
    state = manager or AlignModelManager(language="zh")

    @app.get("/healthz")
    def healthz() -> dict[str, Any]:
        return {"ok": True, "service": "align", "model": state.status()}

    @app.post("/align")
    async def align(request: Request) -> JSONResponse:
        try:
            payload = await request.json()
        except Exception as exc:  # noqa: BLE001
            err = AlignError(ErrorCode.BAD_REQUEST, f"请求体不是合法 JSON：{exc}")
            return JSONResponse({"ok": False, "error": err.to_dict()}, status_code=400)

        report_path = payload.pop("reportPath", None) if isinstance(payload, dict) else None

        # 模型在进程内固定：请求里的 language 与启动语言不一致时必须报错，
        # 不能悄悄用错语言的声学模型（那等于伪造时间）。
        requested_language = payload.get("language") if isinstance(payload, dict) else None
        if (
            isinstance(requested_language, str)
            and requested_language
            and requested_language != state.language
        ):
            err = AlignError(
                ErrorCode.BAD_REQUEST,
                f"本进程只加载了 {state.language} 模型，请求 language={requested_language} 无法生效",
                {"language": requested_language, "loaded": state.language, "hint": f"用 --language {requested_language} 重启"},
            )
            return JSONResponse({"ok": False, "error": err.to_dict()}, status_code=400)

        try:
            with _LOCK:
                result = align_request(payload, manager=state)
        except AlignError as exc:
            log.warning("align failed: %s", exc)
            return JSONResponse(
                {"ok": False, "error": exc.to_dict()}, status_code=exc.http_status
            )
        except Exception as exc:  # noqa: BLE001
            log.exception("align crashed")
            err = AlignError(
                ErrorCode.INTERNAL,
                f"未预期异常：{type(exc).__name__}: {exc}",
            )
            return JSONResponse({"ok": False, "error": err.to_dict()}, status_code=500)

        if isinstance(report_path, str) and report_path:
            try:
                path = Path(report_path).expanduser()
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_text(
                    json.dumps(result.to_report(), ensure_ascii=False, indent=2),
                    encoding="utf-8",
                )
            except Exception as exc:  # noqa: BLE001
                # 报告写失败不影响 words；明确告知调用方
                result.warnings.append(
                    {"code": "REPORT_WRITE_FAILED", "message": f"{type(exc).__name__}: {exc}"}
                )

        return JSONResponse(result.to_dict(), status_code=200)

    return app


app = create_app()


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="services/align HTTP sidecar")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8787)
    parser.add_argument("--language", default="zh")
    parser.add_argument("--model", default=None, help="覆盖 WhisperX align 模型名")
    parser.add_argument("--warmup", action="store_true", help="启动时加载模型（含首次下载）")
    args = parser.parse_args(argv)

    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s %(levelname)s %(name)s %(message)s",
        stream=sys.stderr,
    )

    manager = AlignModelManager(language=args.language, model_name=args.model)
    application = create_app(manager)

    if args.warmup:
        log.info("warming up align model (cache: D:\\cache\\hf) ...")
        try:
            loaded = manager.get()
            log.info("model ready: %s (%dms)", loaded.model_name, loaded.load_ms)
        except AlignError as exc:
            # 不阻止启动：/healthz 会显示错误，/align 返回 503
            log.error("model warmup failed: %s", exc)

    import uvicorn

    uvicorn.run(application, host=args.host, port=args.port, log_level="info")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
