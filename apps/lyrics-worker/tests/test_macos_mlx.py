import inspect
import json
import os
import platform
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

import numpy as np
import soundfile as sf

from app.audio import load_mono_audio

IS_APPLE_SILICON = sys.platform == "darwin" and platform.machine() == "arm64"
WORKER_ROOT = Path(__file__).resolve().parents[1]


class MacosMlxLyricsWorkerTest(unittest.TestCase):
    def test_mlx_worker_app_imports_and_handles_health_and_wake(self) -> None:
        script = "\n".join(
            [
                "import asyncio, json, httpx",
                "import app.aligner, app.audio, app.inference_server, app.language, app.main, app.transcriber",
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
                "LYRICS_BACKEND": "mlx",
                "LYRICS_KEEP_MODEL_WARM": "true",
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
        self.assertEqual(payload["health"]["backend"], "mlx")
        self.assertEqual(payload["health"]["inferenceMode"], "persistent")
        self.assertEqual(payload["health"]["taskQueue"], "lyrics")
        self.assertEqual(payload["unauthStatus"], 401)
        self.assertEqual(payload["authedStatus"], 204)

    def test_load_mono_audio_decodes_and_resamples_stereo_flac(self) -> None:
        sample_rate = 48_000
        duration_seconds = 0.25
        samples = int(sample_rate * duration_seconds)
        t = np.linspace(0, duration_seconds, samples, endpoint=False, dtype=np.float32)
        stereo = np.stack([np.sin(2 * np.pi * 440 * t), np.cos(2 * np.pi * 440 * t)], axis=1)

        with tempfile.TemporaryDirectory() as tmp:
            flac_path = Path(tmp) / "vocals.flac"
            sf.write(flac_path, stereo, sample_rate, format="FLAC")
            mono, target_rate = load_mono_audio(flac_path)

        self.assertEqual(target_rate, 16_000)
        self.assertEqual(mono.ndim, 1)
        self.assertEqual(mono.dtype, np.float32)
        self.assertAlmostEqual(len(mono), int(16_000 * duration_seconds), delta=8)

    @unittest.skipUnless(
        IS_APPLE_SILICON,
        "Requires Apple Silicon macOS (--group mac) environment",
    )
    def test_macos_mlx_runtime_packages_and_api_contract(self) -> None:
        import fastapi
        import httpx
        import mlx.core as mx
        import mlx_qwen3_asr
        import partyroom_activity_worker
        import py3langid
        import scipy
        import soundfile
        import soxr
        import uvicorn

        self.assertIsNotNone(mx)
        self.assertIsNotNone(fastapi)
        self.assertIsNotNone(httpx)
        self.assertIsNotNone(partyroom_activity_worker)
        self.assertIsNotNone(py3langid)
        self.assertIsNotNone(scipy)
        self.assertIsNotNone(soundfile)
        self.assertIsNotNone(soxr)
        self.assertIsNotNone(uvicorn)

        self.assertTrue(hasattr(mlx_qwen3_asr, "Session"))
        self.assertTrue(hasattr(mlx_qwen3_asr, "ForcedAligner"))
        session_sig = inspect.signature(mlx_qwen3_asr.Session.transcribe)
        for param in ("language", "return_timestamps", "forced_aligner", "max_new_tokens"):
            self.assertIn(param, session_sig.parameters)
        aligner_sig = inspect.signature(mlx_qwen3_asr.ForcedAligner.align)
        self.assertGreaterEqual(len(aligner_sig.parameters), 4)


if __name__ == "__main__":
    unittest.main()
