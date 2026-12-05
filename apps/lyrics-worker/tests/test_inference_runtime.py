import asyncio
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from partyroom_activity_worker import ApplicationError

from app.inference_runtime import LyricsInferenceRuntime, resolve_keep_model_warm
from app.inference_server import LyricsSession


class FakeProtocolStream:
    def __init__(self) -> None:
        self.events: list[dict[str, object]] = []

    def write(self, data: str) -> int:
        self.events.append(json.loads(data))
        return len(data)

    def flush(self) -> None:
        pass


class InferenceRuntimeTests(unittest.IsolatedAsyncioTestCase):
    def test_resolve_keep_model_warm_respects_lock_and_explicit_override(self) -> None:
        with patch.dict(os.environ, {}, clear=True):
            self.assertFalse(resolve_keep_model_warm())
        with patch.dict(os.environ, {"LYRICS_BACKEND": "mlx"}, clear=True):
            self.assertTrue(resolve_keep_model_warm())
        with patch.dict(
            os.environ,
            {
                "LYRICS_BACKEND": "mlx",
                "ACTIVITY_PROCESS_LOCK_PATH": "/resource-lock/model.lock",
            },
            clear=True,
        ):
            self.assertFalse(resolve_keep_model_warm())
        with patch.dict(
            os.environ,
            {
                "ACTIVITY_PROCESS_LOCK_PATH": "/resource-lock/model.lock",
                "LYRICS_KEEP_MODEL_WARM": "true",
            },
            clear=True,
        ):
            self.assertTrue(resolve_keep_model_warm())
        with patch.dict(
            os.environ,
            {"LYRICS_BACKEND": "mlx", "LYRICS_KEEP_MODEL_WARM": "false"},
            clear=True,
        ):
            self.assertFalse(resolve_keep_model_warm())

    def test_lyrics_session_reuses_loaded_models_across_requests(self) -> None:
        transcriber_loads = 0
        aligner_loads = 0

        def fake_create_transcriber(*args, **kwargs):
            nonlocal transcriber_loads
            transcriber_loads += 1
            return object()

        def fake_create_aligner(*args, **kwargs):
            nonlocal aligner_loads
            aligner_loads += 1
            return object()

        session = LyricsSession(
            backend="mlx",
            asr_model="asr",
            aligner_model="aligner",
            max_new_tokens=512,
            chunk_seconds=60,
            device="auto",
        )
        with (
            tempfile.TemporaryDirectory() as tmp,
            patch("app.inference_server.create_transcriber", side_effect=fake_create_transcriber),
            patch("app.inference_server.create_aligner", side_effect=fake_create_aligner),
            patch("app.inference_server.transcribe_to_artifacts", return_value="English"),
            patch("app.inference_server.align_to_artifact"),
            patch("app.inference_server.detect_alignment_language", return_value="English"),
        ):
            align_input = Path(tmp) / "align.json"
            align_input.write_text(
                json.dumps({"lines": ["hello"], "lineStarts": [0.0], "lineEnds": [1.0]}),
                encoding="utf-8",
            )
            stream = FakeProtocolStream()
            for _ in range(2):
                session.handle_request(
                    {
                        "type": "transcribe",
                        "inputPath": str(Path(tmp) / "a.flac"),
                        "vttPath": str(Path(tmp) / "a.vtt"),
                        "lyricsPath": str(Path(tmp) / "a.json"),
                    },
                    stream,
                )
                session.handle_request(
                    {
                        "type": "align",
                        "audioPath": str(Path(tmp) / "a.flac"),
                        "alignmentInputPath": str(align_input),
                        "lyricsPath": str(Path(tmp) / "aligned.json"),
                    },
                    stream,
                )

        self.assertEqual(transcriber_loads, 1)
        self.assertEqual(aligner_loads, 1)
        completes = [e for e in stream.events if e.get("type") == "complete"]
        self.assertEqual(len(completes), 4)

    async def test_persistent_runtime_reuses_process_and_stops_on_cancel(self) -> None:
        fake_server = (
            "import json, os, sys, time\n"
            "print(json.dumps({'type': 'ready', 'pid': os.getpid()}), flush=True)\n"
            "for line in sys.stdin:\n"
            "    req = json.loads(line)\n"
            "    if req.get('inputPath') == 'sleep':\n"
            "        time.sleep(30)\n"
            "    if req.get('inputPath') == 'fail':\n"
            "        print(json.dumps({'type': 'error', 'message': 'boom', 'traceback': ''}), flush=True)\n"
            "        continue\n"
            "    print(json.dumps({'type': 'stage', 'stage': 'transcribing'}), flush=True)\n"
            "    print(json.dumps({'type': 'complete', 'language': 'English'}), flush=True)\n"
        )
        runtime = LyricsInferenceRuntime(
            keep_warm=True,
            command=(sys.executable, "-u", "-c", fake_server),
        )
        events: list[dict[str, object]] = []

        async def record(event: dict[str, object]) -> None:
            events.append(event)

        try:
            lang1 = await runtime.transcribe(Path("a"), Path("b"), Path("c"), record)
            pid1 = runtime.diagnostics.get("pid")
            lang2 = await runtime.transcribe(Path("a"), Path("b"), Path("c"), record)
            pid2 = runtime.diagnostics.get("pid")
            self.assertEqual(lang1, "English")
            self.assertEqual(lang2, "English")
            self.assertEqual(pid1, pid2)
            self.assertEqual(len(events), 2)

            # Error stops and resets the subprocess cleanly
            with self.assertRaisesRegex(ApplicationError, "boom"):
                await runtime.transcribe(Path("fail"), Path("b"), Path("c"), record)
            self.assertEqual(runtime.diagnostics["state"], "stopped")

            # Cancellation terminates the running child process
            task = asyncio.create_task(
                runtime.transcribe(Path("sleep"), Path("b"), Path("c"), record)
            )
            await asyncio.sleep(0.15)
            task.cancel()
            with self.assertRaises(asyncio.CancelledError):
                await task
            self.assertEqual(runtime.diagnostics["state"], "stopped")
        finally:
            await runtime.stop()


if __name__ == "__main__":
    unittest.main()
