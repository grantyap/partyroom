import os
from dataclasses import dataclass
from typing import Any, Protocol


def resolve_pytorch_attn_implementation(resolved_device: str) -> str | None:
    explicit = os.getenv("LYRICS_ATTN_IMPLEMENTATION", "").strip()
    if explicit:
        return None if explicit.lower() == "none" else explicit
    return "sdpa" if str(resolved_device).startswith("cuda") else None


@dataclass(frozen=True)
class AlignedWord:
    text: str
    start_time: float
    end_time: float


class ForcedAligner(Protocol):
    def align(
        self,
        *,
        audio: tuple[Any, int],
        text: str,
        language: str,
    ) -> list[AlignedWord]: ...


def resolve_pytorch_dtype(resolved_device: str, torch_module: Any) -> Any:
    explicit = os.getenv("LYRICS_DTYPE", "").strip().lower()
    if explicit and explicit != "auto":
        aliases = {
            "float16": torch_module.float16,
            "fp16": torch_module.float16,
            "bfloat16": torch_module.bfloat16,
            "bf16": torch_module.bfloat16,
            "float32": torch_module.float32,
            "fp32": torch_module.float32,
        }
        if explicit not in aliases:
            raise ValueError(f"Unsupported LYRICS_DTYPE: {explicit}")
        return aliases[explicit]
    # CPU float32 doubles the resident model weights on memory-limited workers.
    if resolved_device.startswith("cuda"):
        return (
            torch_module.bfloat16
            if torch_module.cuda.is_bf16_supported()
            else torch_module.float16
        )
    return torch_module.bfloat16


def resolve_pytorch_device(requested_device: str) -> tuple[str, Any]:
    import torch

    device = (
        "cuda:0"
        if requested_device == "auto" and torch.cuda.is_available()
        else requested_device
    )
    if device == "auto":
        device = "cpu"
    return device, resolve_pytorch_dtype(device, torch)


class MlxForcedAligner:
    def __init__(self, *, model: str) -> None:
        from mlx_qwen3_asr import ForcedAligner

        self._aligner = ForcedAligner(model)

    def align(
        self,
        *,
        audio: tuple[Any, int],
        text: str,
        language: str,
    ) -> list[AlignedWord]:
        samples, sample_rate = audio
        if sample_rate != 16_000:
            raise ValueError("MLX forced alignment requires 16 kHz audio")
        return [
            AlignedWord(
                text=str(word.text),
                start_time=float(word.start_time),
                end_time=float(word.end_time),
            )
            for word in self._aligner.align(samples, text, language)
        ]


class PytorchForcedAligner:
    def __init__(self, *, model: str, device: str) -> None:
        from qwen_asr import Qwen3ForcedAligner

        resolved_device, dtype = resolve_pytorch_device(device)
        attn_impl = resolve_pytorch_attn_implementation(resolved_device)
        kwargs: dict[str, Any] = {
            "dtype": dtype,
            "device_map": resolved_device,
        }
        if attn_impl:
            kwargs["attn_implementation"] = attn_impl
        try:
            self._aligner = Qwen3ForcedAligner.from_pretrained(model, **kwargs)
        except TypeError:
            if "attn_implementation" not in kwargs:
                raise
            kwargs.pop("attn_implementation")
            self._aligner = Qwen3ForcedAligner.from_pretrained(model, **kwargs)

    def align(
        self,
        *,
        audio: tuple[Any, int],
        text: str,
        language: str,
    ) -> list[AlignedWord]:
        return [
            AlignedWord(
                text=str(word.text),
                start_time=float(word.start_time),
                end_time=float(word.end_time),
            )
            for word in self._aligner.align(
                audio=audio,
                text=text,
                language=language,
            )[0]
        ]


def create_aligner(
    backend: str,
    *,
    model: str,
    device: str = "auto",
) -> ForcedAligner:
    if backend == "mlx":
        return MlxForcedAligner(model=model)
    if backend != "pytorch":
        raise ValueError(f"Unsupported lyrics backend: {backend}")
    return PytorchForcedAligner(model=model, device=device)
