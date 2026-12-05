"""Async controller for the persistent lyrics inference subprocess."""

from __future__ import annotations

import asyncio
import json
import os
import sys
import time
from collections import deque
from collections.abc import Awaitable, Callable
from pathlib import Path
from typing import Any

from partyroom_activity_worker import ApplicationError, locked_process_command


def resolve_keep_model_warm() -> bool:
    explicit = os.getenv("LYRICS_KEEP_MODEL_WARM")
    if explicit is not None and explicit.strip() != "":
        return explicit.strip().lower() != "false"
    # Stay warm by default for native Apple Silicon MLX when no shared GPU lock
    # is configured; keep one-shot managed processes as default on CPU/shared
    # NVIDIA hosts unless LYRICS_KEEP_MODEL_WARM=true is opted into.
    backend = os.getenv("LYRICS_BACKEND", "pytorch").strip().lower()
    has_lock = bool(os.getenv("ACTIVITY_PROCESS_LOCK_PATH", "").strip())
    return backend == "mlx" and not has_lock


class LyricsInferenceRuntime:
    def __init__(
        self,
        *,
        keep_warm: bool | None = None,
        command: tuple[str, ...] | None = None,
    ) -> None:
        self._process: asyncio.subprocess.Process | None = None
        self._stderr_task: asyncio.Task[None] | None = None
        self._stderr: deque[str] = deque(maxlen=200)
        self._lock = asyncio.Lock()
        self._keep_warm = resolve_keep_model_warm() if keep_warm is None else keep_warm
        self._command = command or (sys.executable, "-m", "app.inference_server")
        self._diagnostics: dict[str, Any] = {
            "backend": os.getenv("LYRICS_BACKEND", "pytorch"),
            "keepWarm": self._keep_warm,
            "state": "stopped",
        }

    @property
    def keep_warm(self) -> bool:
        return self._keep_warm

    @property
    def diagnostics(self) -> dict[str, Any]:
        return dict(self._diagnostics)

    async def _read_stderr(self, stream: asyncio.StreamReader) -> None:
        while line := await stream.readline():
            text = line.decode(errors="replace").rstrip()
            self._stderr.append(text)
            print(text, file=sys.stderr, flush=True)

    async def _read_event(self) -> dict[str, Any]:
        process = self._process
        if process is None or process.stdout is None:
            raise RuntimeError("Lyrics inference process is not running")
        line = await process.stdout.readline()
        if not line:
            details = "\n".join(self._stderr)[-8000:]
            raise ApplicationError(
                f"Persistent lyrics worker exited unexpectedly: {details}"
            )
        return json.loads(line)

    async def _ensure_started(self) -> None:
        if self._process is not None and self._process.returncode is None:
            return
        self._diagnostics["state"] = "starting"
        self._stderr.clear()
        self._process = await asyncio.create_subprocess_exec(
            *locked_process_command(*self._command),
            stdin=asyncio.subprocess.PIPE,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
        )
        assert self._process.stderr is not None
        self._stderr_task = asyncio.create_task(
            self._read_stderr(self._process.stderr), name="lyrics-inference-stderr"
        )
        event = await self._read_event()
        if event.get("type") != "ready":
            await self.stop()
            raise ApplicationError(
                f"Unable to start persistent lyrics worker: {event.get('message', event)}"
            )
        self._diagnostics = {
            **event,
            "keepWarm": self._keep_warm,
            "state": "ready",
        }

    async def _execute(
        self,
        request: dict[str, Any],
        on_event: Callable[[dict[str, Any]], Awaitable[None]],
    ) -> dict[str, Any]:
        async with self._lock:
            try:
                await self._ensure_started()
                process = self._process
                assert process is not None and process.stdin is not None
                process.stdin.write((json.dumps(request) + "\n").encode())
                await process.stdin.drain()

                started_at = time.perf_counter()
                while True:
                    event = await self._read_event()
                    event_type = event.get("type")
                    if event_type == "complete":
                        self._diagnostics["lastRunSeconds"] = round(
                            time.perf_counter() - started_at, 3
                        )
                        return event
                    if event_type == "error":
                        raise ApplicationError(
                            "Lyrics inference failed: "
                            + str(event.get("message", "unknown error"))
                            + "\n"
                            + str(event.get("traceback", ""))[-6000:]
                        )
                    await on_event(event)
            except BaseException:
                await self.stop()
                raise
            finally:
                if not self._keep_warm:
                    await self.stop()

    async def transcribe(
        self,
        input_path: Path,
        vtt_path: Path,
        lyrics_path: Path,
        on_event: Callable[[dict[str, Any]], Awaitable[None]],
    ) -> str | None:
        result = await self._execute(
            {
                "type": "transcribe",
                "inputPath": str(input_path),
                "vttPath": str(vtt_path),
                "lyricsPath": str(lyrics_path),
            },
            on_event,
        )
        language = result.get("language")
        return str(language) if language is not None else None

    async def align(
        self,
        audio_path: Path,
        alignment_input_path: Path,
        lyrics_path: Path,
        on_event: Callable[[dict[str, Any]], Awaitable[None]],
    ) -> str:
        result = await self._execute(
            {
                "type": "align",
                "audioPath": str(audio_path),
                "alignmentInputPath": str(alignment_input_path),
                "lyricsPath": str(lyrics_path),
            },
            on_event,
        )
        return str(result["language"])

    async def stop(self) -> None:
        process, self._process = self._process, None
        stderr_task, self._stderr_task = self._stderr_task, None
        if process is not None and process.returncode is None:
            process.terminate()
            try:
                await asyncio.wait_for(process.wait(), timeout=5)
            except TimeoutError:
                process.kill()
                await process.wait()
        if stderr_task is not None:
            if not stderr_task.done():
                stderr_task.cancel()
            await asyncio.gather(stderr_task, return_exceptions=True)
        self._diagnostics["state"] = "stopped"
