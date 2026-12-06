"""Fail fast when the AMD stem worker cannot execute ROCm kernels through PyTorch."""

from __future__ import annotations

import os


def verify_amd_rocm() -> str:
    import onnx2torch
    import torch

    hip_version = getattr(torch.version, "hip", None)
    if not hip_version:
        raise SystemExit(
            "PyTorch ROCm/HIP build is required; refusing to start a non-ROCm AMD stem worker."
        )
    if not torch.cuda.is_available():
        raise SystemExit(
            "PyTorch ROCm GPU is unavailable; refusing to start a CPU-only AMD stem worker."
        )
    if not callable(getattr(onnx2torch, "convert", None)):
        raise SystemExit("onnx2torch is unavailable for PyTorch ONNX stem inference.")

    device_name = torch.cuda.get_device_name(0)
    use_autocast = os.getenv("STEM_USE_AUTOCAST", "false").lower() == "true"
    dtypes = [torch.float32]
    if use_autocast:
        dtypes.append(torch.float16)

    # On APUs such as Radeon 680M (gfx1035), torch.cuda.is_available() can return True
    # even when kernel launch fails without HSA_OVERRIDE_GFX_VERSION=10.3.0.
    try:
        for dtype in dtypes:
            left = torch.ones((16, 16), device="cuda:0", dtype=dtype)
            right = torch.ones((16, 16), device="cuda:0", dtype=dtype)
            product = left @ right
            torch.cuda.synchronize()
            if not bool(torch.isfinite(product).all().item()):
                raise RuntimeError(f"Non-finite ROCm matmul output for {dtype}")
    except Exception as exc:
        raise SystemExit(
            f"AMD ROCm kernel check failed on {device_name} (ROCm {hip_version}): {exc}. "
            "Verify /dev/kfd, /dev/dri, and HSA_OVERRIDE_GFX_VERSION (e.g. 10.3.0 for gfx1035)."
        ) from exc

    precision = "fp16 autocast" if use_autocast else "fp32"
    return (
        f"AMD stem worker is using {device_name} (ROCm {hip_version}) "
        f"through PyTorch ONNX inference ({precision})"
    )


if __name__ == "__main__":
    print(verify_amd_rocm(), flush=True)
