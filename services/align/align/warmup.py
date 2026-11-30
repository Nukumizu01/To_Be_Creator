"""预热对齐模型（下载到 D:\\cache\\hf），setup.ps1 -Warmup 会调用。"""

from __future__ import annotations

import logging
import sys

from .model import AlignModelManager

logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s %(message)s", stream=sys.stderr)


def main() -> int:
    manager = AlignModelManager(language="zh")
    status = manager.status()
    print(f"cacheRoot : {status['cacheRoot']}")
    print(f"model     : {status['model']}")
    try:
        loaded = manager.get()
    except Exception as exc:  # noqa: BLE001
        print(f"FAILED: {exc}", file=sys.stderr)
        return 1
    print(f"loaded    : {loaded.model_name} in {loaded.load_ms}ms")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
