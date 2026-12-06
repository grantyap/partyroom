import json
import os
import platform
import subprocess
import sys
import tempfile
import threading
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from app.separator_server import (
    _enable_concurrent_audio_writes,
    _install_mlx_progress,
    _install_pytorch_mdx_onnx_loader,
    _onnx_runtime_mode,
    _progress_iterator,
    _separator_options,
    _skip_unused_audio_separator_match_pass,
)

IS_APPLE_SILICON = sys.platform == "darwin" and platform.machine() == "arm64"
WORKER_ROOT = Path(__file__).resolve().parents[1]


class SeparatorServerTest(unittest.TestCase):
    def test_reports_each_progress_item(self):
        events = []
        reporting_tqdm = _progress_iterator(events.append)

        self.assertEqual(list(reporting_tqdm(["a", "b"])), ["a", "b"])
        self.assertEqual(
            events,
            [
                {
                    "type": "progress",
                    "pass": 1,
                    "completed": 1,
                    "total": 2,
                },
                {
                    "type": "progress",
                    "pass": 1,
                    "completed": 2,
                    "total": 2,
                },
            ],
        )

    def test_configures_fast_overlap_and_batch_size(self):
        with (
            tempfile.TemporaryDirectory() as directory,
            patch.dict(
                os.environ,
                {"STEM_MDX_OVERLAP": "0.1", "STEM_MDX_BATCH_SIZE": "2"},
            ),
        ):
            options = _separator_options(
                Path(directory) / "models", Path(directory) / "output"
            )

        self.assertEqual(options["mdx_params"]["overlap"], 0.1)
        self.assertEqual(options["mdx_params"]["batch_size"], 2)

    def test_rejects_invalid_overlap(self):
        with (
            tempfile.TemporaryDirectory() as directory,
            patch.dict(os.environ, {"STEM_MDX_OVERLAP": "1"}),
            self.assertRaisesRegex(ValueError, "STEM_MDX_OVERLAP"),
        ):
            _separator_options(Path(directory) / "models", Path(directory) / "output")

    def test_validates_onnx_runtime_mode(self):
        with patch.dict(os.environ, {}, clear=False):
            os.environ.pop("STEM_ONNX_RUNTIME", None)
            self.assertEqual(_onnx_runtime_mode(), "onnxruntime")
        with patch.dict(os.environ, {"STEM_ONNX_RUNTIME": "pytorch"}):
            self.assertEqual(_onnx_runtime_mode(), "pytorch")
        with patch.dict(os.environ, {"STEM_ONNX_RUNTIME": "rocm"}):
            with self.assertRaisesRegex(ValueError, "STEM_ONNX_RUNTIME"):
                _onnx_runtime_mode()

    def test_pytorch_mdx_onnx_loader_converts_on_gpu_and_refuses_cpu(self):
        from audio_separator.separator.architectures.mdx_separator import MDXSeparator

        original = MDXSeparator.load_model
        autocast_calls = []

        class FakeAutocast:
            def __init__(self, *, device_type, dtype):
                autocast_calls.append((device_type, dtype))

            def __enter__(self):
                return self

            def __exit__(self, *_args):
                return False

        class FakeOutput:
            def float(self):
                return "fp32-output"

        class FakeTorchModel:
            def __init__(self):
                self.device = None
                self.eval_called = False

            def to(self, device):
                self.device = device
                return self

            def eval(self):
                self.eval_called = True
                return self

            def __call__(self, _spek):
                return FakeOutput()

        fake_model = FakeTorchModel()
        fake_onnx = SimpleNamespace(load=lambda path: ("loaded", path))
        fake_o2t = SimpleNamespace(convert=lambda _model: fake_model)
        fake_torch = SimpleNamespace(
            version=SimpleNamespace(hip="6.4.43484"),
            float16="float16",
            autocast=FakeAutocast,
            cuda=SimpleNamespace(is_available=lambda: True),
        )
        try:
            _install_pytorch_mdx_onnx_loader()
            with patch.dict(
                sys.modules,
                {"onnx": fake_onnx, "onnx2torch": fake_o2t, "torch": fake_torch},
            ):
                gpu_sep = SimpleNamespace(
                    model_path="/models/Kim_Vocal_2.onnx",
                    torch_device=SimpleNamespace(type="cuda"),
                    use_autocast=True,
                )
                MDXSeparator.load_model(gpu_sep)
                self.assertTrue(gpu_sep.uses_pytorch_inference)
                self.assertEqual(gpu_sep.onnx_execution_provider, ["PyTorchROCm"])
                self.assertTrue(fake_model.eval_called)
                self.assertEqual(gpu_sep.model_run("spek"), "fp32-output")
                self.assertEqual(autocast_calls, [("cuda", "float16")])

                cpu_sep = SimpleNamespace(
                    model_path="/models/Kim_Vocal_2.onnx",
                    torch_device=SimpleNamespace(type="cpu"),
                    use_autocast=False,
                )
                with self.assertRaisesRegex(RuntimeError, "refusing to fall back to CPU"):
                    MDXSeparator.load_model(cpu_sep)
        finally:
            MDXSeparator.load_model = original

    def test_skips_discarded_match_mix_pass(self):
        from audio_separator.separator.architectures.mdx_separator import MDXSeparator

        original = MDXSeparator.demix
        try:
            _skip_unused_audio_separator_match_pass()
            mix = object()
            separator = SimpleNamespace(invert_using_spec=False)
            self.assertIs(MDXSeparator.demix(separator, mix, is_match_mix=True), mix)
        finally:
            MDXSeparator.demix = original

    def test_writes_audio_stems_concurrently(self):
        barrier = threading.Barrier(2)
        written = []

        class ModelInstance:
            def final_process(self, stem_path, _source, _stem_name):
                barrier.wait(timeout=1)
                written.append(stem_path)

            def separate(self):
                self.final_process("instrumental.flac", object(), "Instrumental")
                self.final_process("vocals.flac", object(), "Vocals")
                return ["instrumental.flac", "vocals.flac"]

        separator = SimpleNamespace(model_instance=ModelInstance())
        _enable_concurrent_audio_writes(separator, 2)

        outputs = separator.model_instance.separate()

        self.assertEqual(outputs, ["instrumental.flac", "vocals.flac"])
        self.assertCountEqual(written, outputs)

    def test_mlx_worker_app_imports_and_handles_health_and_wake(self):
        script = "\n".join(
            [
                "import asyncio, json, httpx",
                "import app.main, app.model, app.separator_runtime, app.separator_server",
                "async def run():",
                "    transport = httpx.ASGITransport(app=app.main.app)",
                "    async with httpx.AsyncClient(transport=transport, base_url='http://test') as client:",
                "        health = await client.get('/health')",
                "        unauth = await client.post('/wake')",
                "        authed = await client.post('/wake', headers={'Authorization': 'Bearer test-token'})",
                "    print(json.dumps({",
                "        'healthStatus': health.status_code,",
                "        'health': health.json(),",
                "        'unauthStatus': unauth.status_code,",
                "        'authedStatus': authed.status_code,",
                "    }))",
                "asyncio.run(run())",
            ]
        )
        with tempfile.TemporaryDirectory() as tmp:
            env = {
                **os.environ,
                "ACTIVITY_WORKER_API_URL": "http://127.0.0.1:3211/activities/workers/",
                "ACTIVITY_WORKER_TOKEN": "test-token",
                "MODEL_DIR": tmp,
                "STEM_BACKEND": "mlx",
                "WORK_DIR": tmp,
            }
            result = subprocess.run(
                [sys.executable, "-c", script],
                cwd=WORKER_ROOT,
                env=env,
                check=True,
                capture_output=True,
                text=True,
            )

        payload = json.loads(result.stdout)
        self.assertEqual(payload["healthStatus"], 200)
        self.assertEqual(payload["health"]["taskQueue"], "stems")
        self.assertEqual(payload["unauthStatus"], 401)
        self.assertEqual(payload["authedStatus"], 204)

    @unittest.skipUnless(
        IS_APPLE_SILICON,
        "Requires Apple Silicon macOS (--group mac) environment",
    )
    def test_macos_mlx_runtime_packages_and_progress_hooks(self):
        import audioread
        import fastapi
        import httpx
        import mlx.core as mx
        import partyroom_activity_worker
        import uvicorn
        from mlx_audio_separator import Separator
        from mlx_audio_separator.separator.architectures import (
            mdx_separator,
            mdxc_separator,
            vr_separator,
        )

        self.assertIsNotNone(audioread)
        self.assertIsNotNone(fastapi)
        self.assertIsNotNone(httpx)
        self.assertIsNotNone(mx)
        self.assertIsNotNone(partyroom_activity_worker)
        self.assertIsNotNone(uvicorn)
        self.assertTrue(callable(getattr(Separator, "_set_strict_separation_errors", None)))
        self.assertTrue(callable(getattr(Separator, "load_model", None)))
        self.assertTrue(callable(getattr(Separator, "separate", None)))

        originals = (mdx_separator.tqdm, mdxc_separator.tqdm, vr_separator.tqdm)
        try:
            reporting_tqdm = _progress_iterator(lambda _event: None)
            _install_mlx_progress(reporting_tqdm)
            self.assertIs(mdx_separator.tqdm, reporting_tqdm)
            self.assertIs(mdxc_separator.tqdm, reporting_tqdm)
            self.assertIs(vr_separator.tqdm, reporting_tqdm)
        finally:
            mdx_separator.tqdm, mdxc_separator.tqdm, vr_separator.tqdm = originals


if __name__ == "__main__":
    unittest.main()
