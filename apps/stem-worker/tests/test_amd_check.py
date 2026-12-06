import os
import sys
import unittest
from types import SimpleNamespace
from unittest.mock import patch

from app import amd_check


class FakeTensor:
    def __init__(self, *, finite: bool = True) -> None:
        self._finite = finite

    def __matmul__(self, _other: "FakeTensor") -> "FakeTensor":
        return FakeTensor(finite=self._finite)

    def all(self) -> "FakeTensor":
        return self

    def item(self) -> bool:
        return self._finite


class StemAmdCheckTest(unittest.TestCase):
    def _fake_torch(
        self,
        *,
        hip: str | None = "6.4.43484",
        available: bool = True,
        kernel_error: Exception | None = None,
    ):
        dtypes = []

        def ones(_shape, *, device, dtype):
            dtypes.append((device, dtype))
            if kernel_error is not None:
                raise kernel_error
            return FakeTensor()

        return SimpleNamespace(
            version=SimpleNamespace(hip=hip),
            float32="torch.float32",
            float16="torch.float16",
            ones=ones,
            isfinite=lambda tensor: tensor,
            cuda=SimpleNamespace(
                is_available=lambda: available,
                get_device_name=lambda _idx: "AMD Radeon Graphics",
                synchronize=lambda: None,
            ),
        ), dtypes

    def test_rejects_non_rocm_torch(self) -> None:
        fake, _ = self._fake_torch(hip=None)
        fake_o2t = SimpleNamespace(convert=lambda model: model)
        with patch.dict(sys.modules, {"torch": fake, "onnx2torch": fake_o2t}):
            with self.assertRaisesRegex(SystemExit, "PyTorch ROCm/HIP build is required"):
                amd_check.verify_amd_rocm()

    def test_fails_fast_when_kernel_launch_fails(self) -> None:
        fake, _ = self._fake_torch(
            kernel_error=RuntimeError("HIP error: invalid device function")
        )
        fake_o2t = SimpleNamespace(convert=lambda model: model)
        with patch.dict(sys.modules, {"torch": fake, "onnx2torch": fake_o2t}):
            with self.assertRaisesRegex(SystemExit, "HSA_OVERRIDE_GFX_VERSION"):
                amd_check.verify_amd_rocm()

    def test_verifies_fp16_when_autocast_enabled(self) -> None:
        fake, dtypes = self._fake_torch()
        fake_o2t = SimpleNamespace(convert=lambda model: model)
        with (
            patch.dict(sys.modules, {"torch": fake, "onnx2torch": fake_o2t}),
            patch.dict(os.environ, {"STEM_USE_AUTOCAST": "true"}),
        ):
            message = amd_check.verify_amd_rocm()
        self.assertIn("fp16 autocast", message)
        self.assertEqual(
            list(dict.fromkeys(dtypes)),
            [("cuda:0", "torch.float32"), ("cuda:0", "torch.float16")],
        )


if __name__ == "__main__":
    unittest.main()
