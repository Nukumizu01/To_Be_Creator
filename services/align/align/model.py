"""WhisperX 对齐模型管理：懒加载、CPU、缓存只落 D 盘。

模型不可用时抛 ALIGN_MODEL_UNAVAILABLE / ALIGN_MODEL_LOAD_FAILED，
调用方必须原样上报，**不允许**用均分 / 猜词伪造时间。
"""

from __future__ import annotations

import os
import threading
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from .errors import AlignError, ErrorCode

# 必须在 import torch / transformers / whisperx 之前设置缓存目录。
_CACHE_ROOT = os.environ.get("ALIGN_CACHE_ROOT", r"D:\cache")
os.environ.setdefault("HF_HOME", str(Path(_CACHE_ROOT) / "hf"))
os.environ.setdefault("HUGGINGFACE_HUB_CACHE", str(Path(_CACHE_ROOT) / "hf" / "hub"))
os.environ.setdefault("TORCH_HOME", str(Path(_CACHE_ROOT) / "torch"))
os.environ.setdefault("NLTK_DATA", str(Path(_CACHE_ROOT) / "nltk"))
# 本机直连 huggingface.co 会 connect timeout；默认走镜像（可用 HF_ENDPOINT 覆盖）。
os.environ.setdefault(
    "HF_ENDPOINT", os.environ.get("ALIGN_HF_ENDPOINT", "https://hf-mirror.com")
)
# 本机到 xet CAS（cas-bridge.xethub.hf.co）会 read timeout，强制走普通 HTTP。
os.environ.setdefault("HF_HUB_DISABLE_XET", "1")
os.environ.setdefault("HF_HUB_DISABLE_SYMLINKS_WARNING", "1")

DEFAULT_ALIGN_MODELS: dict[str, str] = {
    "zh": "jonatasgrosman/wav2vec2-large-xlsr-53-chinese-zh-cn",
    "en": "facebook/wav2vec2-base-960h",
}


@dataclass(frozen=True)
class LoadedModel:
    model: Any
    metadata: dict[str, Any]
    model_name: str
    load_ms: int


class AlignModelManager:
    """一个进程一份模型。uvicorn 单 worker + lock 串行推理。"""

    def __init__(
        self,
        language: str = "zh",
        device: str = "cpu",
        model_name: str | None = None,
    ) -> None:
        if device != "cpu":
            raise ValueError("services/align 只允许 CPU（8GB 显存留给 GPT-SoVITS）")
        self.language = language
        self.device = device
        self.requested_model = (
            model_name
            or os.environ.get("ALIGN_MODEL_NAME")
            or DEFAULT_ALIGN_MODELS.get(language)
        )
        self._lock = threading.Lock()
        self._loaded: LoadedModel | None = None
        self._error: AlignError | None = None
        self._loading = False

    # ---------------- 状态 ----------------

    @property
    def model_name(self) -> str | None:
        if self._loaded is not None:
            return self._loaded.model_name
        return self.requested_model

    def status(self) -> dict[str, Any]:
        return {
            "loaded": self._loaded is not None,
            "loading": self._loading,
            "language": self.language,
            "device": self.device,
            "model": self.model_name,
            "cacheRoot": _CACHE_ROOT,
            "error": self._error.to_dict() if self._error else None,
        }

    # ---------------- 加载 ----------------

    def get(self) -> LoadedModel:
        with self._lock:
            if self._loaded is not None:
                return self._loaded
            if self._error is not None:
                raise self._error
            self._loading = True
            try:
                self._loaded = self._load()
                return self._loaded
            except AlignError as exc:
                self._error = exc
                raise
            finally:
                self._loading = False

    def _has_local_weights(self) -> bool:
        """缓存里已有 pytorch_model.bin 时优先离线加载（不联网、不碰 safetensors）。"""
        if not self.requested_model:
            return False
        hub = Path(
            os.environ.get("HUGGINGFACE_HUB_CACHE")
            or (Path(os.environ.get("HF_HOME", str(Path(_CACHE_ROOT) / "hf"))) / "hub")
        )
        repo_dir = "models--" + self.requested_model.replace("/", "--")
        return any(hub.glob(f"{repo_dir}/snapshots/*/pytorch_model.bin"))

    def _ensure_snapshot(self) -> None:
        """首次运行：只拉 .bin 权重与配置，跳过 safetensors。

        本机镜像的 main/model.safetensors 不可用，而 transformers 默认优先
        safetensors；显式忽略它，后续用 pytorch_model.bin 离线加载。
        """
        if not self.requested_model:
            return
        from huggingface_hub import snapshot_download

        snapshot_download(
            repo_id=self.requested_model,
            cache_dir=os.environ.get("HUGGINGFACE_HUB_CACHE"),
            ignore_patterns=[
                "*.safetensors",
                "*.safetensors.index.json",
                "*.h5",
                "*.msgpack",
                "*.ot",
            ],
        )

    def _load(self) -> LoadedModel:
        t0 = time.perf_counter()
        try:
            import torch  # noqa: F401  仅验证 torch 可用
            import whisperx
        except Exception as exc:  # noqa: BLE001
            raise AlignError(
                ErrorCode.ALIGN_MODEL_UNAVAILABLE,
                "WhisperX / torch 不可用，本请求没有产出任何时间（未做估算）",
                {
                    "reason": f"{type(exc).__name__}: {exc}",
                    "hint": "运行 services\\align\\setup.ps1 安装独立 venv；确认 python -c 'import whisperx'",
                },
            ) from exc

        # WhisperX 分句依赖 nltk punkt_tab；预置到 D 盘，避免运行时写 C 盘用户目录。
        try:
            import nltk

            try:
                nltk.data.find("tokenizers/punkt_tab")
            except LookupError:
                nltk.download(
                    "punkt_tab",
                    download_dir=os.environ.get("NLTK_DATA"),
                    quiet=True,
                )
        except Exception:  # noqa: BLE001 - 分句失败会让 whisperx 自己再试一次，不阻塞模型加载
            pass

        try:
            cache_only = self._has_local_weights()
            if not cache_only:
                try:
                    self._ensure_snapshot()
                except Exception:  # noqa: BLE001 - 网络失败时让 load_align_model 报更具体的错
                    pass
                cache_only = self._has_local_weights()
            if cache_only:
                try:
                    model, metadata = whisperx.load_align_model(
                        language_code=self.language,
                        device=self.device,
                        model_name=self.requested_model,
                        model_cache_only=True,
                    )
                except Exception:  # noqa: BLE001 - 缓存不完整时回退到联网补齐
                    model, metadata = whisperx.load_align_model(
                        language_code=self.language,
                        device=self.device,
                        model_name=self.requested_model,
                    )
            else:
                model, metadata = whisperx.load_align_model(
                    language_code=self.language,
                    device=self.device,
                    model_name=self.requested_model,
                )
        except Exception as exc:  # noqa: BLE001
            raise AlignError(
                ErrorCode.ALIGN_MODEL_LOAD_FAILED,
                f"对齐模型加载失败（{self.requested_model}），未产出任何时间",
                {
                    "reason": f"{type(exc).__name__}: {exc}",
                    "hfHome": os.environ.get("HF_HOME"),
                    "hint": "首次运行需要联网下载 wav2vec2 权重到 D:\\cache\\hf；可先跑 python -m align.warmup",
                },
            ) from exc

        load_ms = int((time.perf_counter() - t0) * 1000)
        return LoadedModel(
            model=model,
            metadata=metadata,
            model_name=self.requested_model or "whisperx-default",
            load_ms=load_ms,
        )
