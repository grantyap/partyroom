"""Fail fast when the AMD lyrics worker cannot execute ROCm kernels through PyTorch."""

from __future__ import annotations

import os

from .aligner import resolve_pytorch_device


def verify_amd_rocm() -> str:
    import torch

    hip_version = getattr(torch.version, "hip", None)
    if not hip_version:
        raise SystemExit(
            "PyTorch ROCm/HIP build is required; refusing to start a non-ROCm AMD lyrics worker."
        )
    if not torch.cuda.is_available():
        raise SystemExit(
            "PyTorch ROCm GPU is unavailable; refusing to start a CPU-only AMD lyrics worker."
        )

    device_name = torch.cuda.get_device_name(0)
    resolved_device, inference_dtype = resolve_pytorch_device(
        os.getenv("LYRICS_DEVICE", "cuda:0")
    )
    dtypes = [torch.float32]
    if inference_dtype != torch.float32:
        dtypes.append(inference_dtype)

    # On APUs such as Radeon 680M (gfx1035), torch.cuda.is_available() can return True
    # even when kernel launch fails without HSA_OVERRIDE_GFX_VERSION=10.3.0.
    try:
        for dtype in dtypes:
            left = torch.ones((16, 16), device=resolved_device, dtype=dtype)
            right = torch.ones((16, 16), device=resolved_device, dtype=dtype)
            product = left @ right
            torch.cuda.synchronize()
            if not bool(torch.isfinite(product).all().item()):
                raise RuntimeError(f"Non-finite ROCm matmul output for {dtype}")
    except Exception as exc:
        raise SystemExit(
            f"AMD ROCm kernel check failed on {device_name} (ROCm {hip_version}): {exc}. "
            "Verify /dev/kfd, /dev/dri, and HSA_OVERRIDE_GFX_VERSION (e.g. 10.3.0 for gfx1035)."
        ) from exc

    return f"AMD lyrics worker is using {device_name} (ROCm {hip_version}, {inference_dtype})"


if __name__ == "__main__":
    print(verify_amd_rocm(), flush=True)
