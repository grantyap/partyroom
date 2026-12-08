import os
import sys
import unittest
from types import SimpleNamespace
from unittest.mock import patch

from app import amd_check


class FakeTensor:
    def __init__(self, value: float = 16.0, *, finite: bool = True) -> None:
        self._value = value
        self._finite = finite

    def __matmul__(self, _other: "FakeTensor") -> "FakeTensor":
        return FakeTensor(self._value, finite=self._finite)

    def all(self) -> "FakeTensor":
        return self

    def item(self) -> bool:
        return self._finite


class AmdCheckTest(unittest.TestCase):
    def _fake_torch(
        self,
        *,
        hip: str | None = "6.4.43484",
        available: bool = True,
        bf16: bool = True,
        kernel_error: Exception | None = None,
        finite: bool = True,
    ):
        synced = []

        def ones(_shape, *, device, dtype):
            if kernel_error is not None:
                raise kernel_error
            return FakeTensor(finite=finite)

        return SimpleNamespace(
            version=SimpleNamespace(hip=hip),
            float32="torch.float32",
            float16="torch.float16",
            bfloat16="torch.bfloat16",
            ones=ones,
            isfinite=lambda tensor: tensor,
            cuda=SimpleNamespace(
                is_available=lambda: available,
                is_bf16_supported=lambda: bf16,
                get_device_name=lambda _idx: "AMD Radeon Graphics",
                synchronize=lambda: synced.append(True),
            ),
        ), synced

    def test_rejects_non_rocm_torch(self) -> None:
        fake, _ = self._fake_torch(hip=None)
        with patch.dict(sys.modules, {"torch": fake}):
            with self.assertRaisesRegex(SystemExit, "PyTorch ROCm/HIP build is required"):
                amd_check.verify_amd_rocm()

    def test_rejects_unavailable_gpu(self) -> None:
        fake, _ = self._fake_torch(available=False)
        with patch.dict(sys.modules, {"torch": fake}):
            with self.assertRaisesRegex(SystemExit, "PyTorch ROCm GPU is unavailable"):
                amd_check.verify_amd_rocm()

    def test_fails_fast_when_kernel_execution_errors(self) -> None:
        fake, _ = self._fake_torch(
            kernel_error=RuntimeError("HIP error: invalid device function")
        )
        with patch.dict(sys.modules, {"torch": fake}):
            with self.assertRaisesRegex(SystemExit, "HSA_OVERRIDE_GFX_VERSION"):
                amd_check.verify_amd_rocm()

    def test_verifies_kernel_execution_on_rocm_gpu(self) -> None:
        fake, synced = self._fake_torch(bf16=True)
        with patch.dict(sys.modules, {"torch": fake}), patch.dict(
            os.environ, {}, clear=True
        ):
            message = amd_check.verify_amd_rocm()
        self.assertIn("AMD Radeon Graphics", message)
        self.assertIn("ROCm 6.4.43484", message)
        self.assertIn("torch.bfloat16", message)
        self.assertEqual(len(synced), 2)

    def test_verifies_explicit_float16_dtype_override(self) -> None:
        fake, synced = self._fake_torch(bf16=True)
        with patch.dict(sys.modules, {"torch": fake}), patch.dict(
            os.environ, {"LYRICS_DTYPE": "float16"}, clear=True
        ):
            message = amd_check.verify_amd_rocm()
        self.assertIn("torch.float16", message)
        self.assertEqual(len(synced), 2)


if __name__ == "__main__":
    unittest.main()
