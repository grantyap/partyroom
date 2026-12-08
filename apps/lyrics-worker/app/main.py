import asyncio
import json
import os
import shutil
import sys
from collections.abc import Awaitable, Callable
from contextlib import asynccontextmanager
from pathlib import Path

import httpx
from fastapi import FastAPI, Header, HTTPException, Response
from partyroom_activity_worker import ActivityContext, Worker, replace_url_origin

from .activities_generated import (
    AlignLyricsInput,
    AlignLyricsOutput,
    TranscribeInput,
    TranscribeOutput,
    align_lyrics,
    transcribe,
)
from .chunked import cleanup_stale_work, write_text_atomic
from .inference_runtime import LyricsInferenceRuntime
from .settings import positive_int_setting


WORK_DIR = Path(os.getenv("WORK_DIR", "/work"))
ASR_MODEL = os.getenv("LYRICS_ASR_MODEL", "Qwen/Qwen3-ASR-0.6B")
ALIGNER_MODEL = os.getenv("LYRICS_ALIGNER_MODEL", "Qwen/Qwen3-ForcedAligner-0.6B")
MAX_BYTES = int(os.getenv("MAX_MEDIA_BYTES", str(2 * 1024 * 1024 * 1024)))
MAX_NEW_TOKENS = positive_int_setting("LYRICS_MAX_NEW_TOKENS", 1024)
CHUNK_SECONDS = positive_int_setting("LYRICS_CHUNK_SECONDS", 60)
API_URL = os.environ["ACTIVITY_WORKER_API_URL"].rstrip("/") + "/"
TOKEN = os.environ["ACTIVITY_WORKER_TOKEN"]
ARTIFACT_ORIGIN = os.getenv("ACTIVITY_ARTIFACT_ORIGIN")
LYRICS_BACKEND = os.getenv("LYRICS_BACKEND", "pytorch")
LYRICS_DEVICE = os.getenv("LYRICS_DEVICE", "auto")
PROGRESS_PREFIX = "partyroom-progress:"

worker = Worker(
    api_url=API_URL,
    token=TOKEN,
    worker_id=os.getenv("ACTIVITY_WORKER_ID", "lyrics-worker"),
    task_queue="lyrics",
    max_concurrent_activities=int(os.getenv("LYRICS_WORKER_CONCURRENCY", "2")),
    artifact_origin=ARTIFACT_ORIGIN,
)
inference_runtime = LyricsInferenceRuntime()


async def download(
    url: str,
    destination: Path,
    on_progress: Callable[[int, int], Awaitable[None]] | None = None,
) -> None:
    size = 0
    async with httpx.AsyncClient(
        timeout=httpx.Timeout(60, read=600), follow_redirects=True
    ) as client:
        artifact_url = (
            replace_url_origin(url, ARTIFACT_ORIGIN) if ARTIFACT_ORIGIN else url
        )
        async with client.stream("GET", artifact_url) as response:
            response.raise_for_status()
            declared_size = int(response.headers.get("content-length", "0"))
            if declared_size > MAX_BYTES:
                raise ValueError("Input exceeds MAX_MEDIA_BYTES")
            if on_progress is not None:
                await on_progress(0, declared_size)
            with destination.open("wb") as output:
                async for chunk in response.aiter_bytes():
                    size += len(chunk)
                    if size > MAX_BYTES:
                        raise ValueError("Input exceeds MAX_MEDIA_BYTES")
                    await asyncio.to_thread(output.write, chunk)
                    if on_progress is not None:
                        await on_progress(size, declared_size)


async def _report_transcription_event(
    context: ActivityContext, progress: dict[str, object]
) -> None:
    stage = progress.get("stage")
    if stage == "preprocessing":
        await context.report_progress(0.45, "Preparing vocal audio")
        return
    if stage == "loadingModel":
        await context.report_progress(0.375, f"Loading {ASR_MODEL}")
        return
    if stage == "transcribing":
        await context.report_progress(
            0.5, f"Transcribing and aligning with {ASR_MODEL}"
        )
        return
    if stage == "writing":
        await context.report_progress(0.75, "Writing timed lyric artifacts")
        return
    if "completed" in progress and "total" in progress:
        completed = int(progress["completed"])  # type: ignore[arg-type]
        total = int(progress["total"])  # type: ignore[arg-type]
        await context.report_progress(
            0.5 + 0.25 * completed / total,
            f"Transcribed and aligned chunk {completed} of {total}",
        )


async def run_transcription(
    context: ActivityContext, input_path: Path, vtt_path: Path, lyrics_path: Path
) -> str | None:
    if inference_runtime.keep_warm:
        return await inference_runtime.transcribe(
            input_path,
            vtt_path,
            lyrics_path,
            lambda event: _report_transcription_event(context, event),
        )

    result_path = lyrics_path.with_name("transcription-result.json")

    async def process_output(line: str) -> None:
        if not line.startswith(PROGRESS_PREFIX):
            return
        await _report_transcription_event(
            context, json.loads(line[len(PROGRESS_PREFIX) :])
        )

    await context.run_process(
        sys.executable,
        "-m",
        "app.transcription_process",
        LYRICS_BACKEND,
        ASR_MODEL,
        ALIGNER_MODEL,
        str(MAX_NEW_TOKENS),
        str(CHUNK_SECONDS),
        LYRICS_DEVICE,
        str(input_path),
        str(vtt_path),
        str(lyrics_path),
        str(result_path),
        on_stdout_line=process_output,
    )
    return json.loads(result_path.read_text(encoding="utf-8")).get("language")


async def _report_alignment_event(
    context: ActivityContext, progress: dict[str, object]
) -> None:
    stage = progress.get("stage")
    if stage == "detectingLanguage":
        await context.report_progress(0.25, "Detecting lyrics language")
    elif stage == "loadingModel":
        await context.report_progress(0.3, f"Loading {ALIGNER_MODEL}")
    elif stage == "preprocessing":
        await context.report_progress(0.4, "Preparing vocal audio")
    elif stage == "aligning":
        await context.report_progress(0.55, "Aligning lyric transcript")
    elif stage == "alignedChunk":
        completed = int(progress["completed"])  # type: ignore[arg-type]
        total = int(progress["total"])  # type: ignore[arg-type]
        await context.report_progress(
            0.55 + 0.2 * completed / total,
            f"Aligned lyric chunk {completed} of {total}",
        )
    elif stage == "writing":
        await context.report_progress(0.75, "Writing word-timed lyrics")


async def run_alignment(
    context: ActivityContext,
    input_path: Path,
    alignment_input_path: Path,
    lyrics_path: Path,
) -> str:
    if inference_runtime.keep_warm:
        return await inference_runtime.align(
            input_path,
            alignment_input_path,
            lyrics_path,
            lambda event: _report_alignment_event(context, event),
        )

    result_path = lyrics_path.with_name("alignment-result.json")

    async def process_output(line: str) -> None:
        if not line.startswith(PROGRESS_PREFIX):
            return
        await _report_alignment_event(
            context, json.loads(line[len(PROGRESS_PREFIX) :])
        )

    await context.run_process(
        sys.executable,
        "-m",
        "app.alignment_process",
        LYRICS_BACKEND,
        ALIGNER_MODEL,
        LYRICS_DEVICE,
        str(input_path),
        str(alignment_input_path),
        str(lyrics_path),
        str(result_path),
        on_stdout_line=process_output,
    )
    result = json.loads(result_path.read_text(encoding="utf-8"))
    return str(result["language"])


@worker.activity(transcribe)
async def transcribe_activity(context: ActivityContext, activity: TranscribeInput) -> TranscribeOutput:
    directory = WORK_DIR / f"{context.info.activity_id}-{context.info.attempt}"
    input_path = directory / "vocals.flac"
    vtt_path = directory / "lyrics.vtt"
    lyrics_path = directory / "timed-lyrics.json"
    directory.mkdir(parents=True, exist_ok=True)
    try:
        await context.report_progress(0, "Downloading vocal stem")
        await download(
            activity.audio_url,
            input_path,
            context.progress_reporter(0, 0.25, "Downloading vocal stem"),
        )
        await context.report_progress(0.25, "Preparing transcription")
        language = await run_transcription(context, input_path, vtt_path, lyrics_path)
        await context.report_progress(0.75, "Uploading timed lyric artifacts")
        if vtt_path.stat().st_size > MAX_BYTES or lyrics_path.stat().st_size > MAX_BYTES:
            raise ValueError("Output exceeds MAX_MEDIA_BYTES")
        lyrics_artifact_id, timed_lyrics_artifact_id = await asyncio.gather(
            context.upload_artifact(
                "lyricsArtifactId",
                vtt_path,
                "text/vtt",
                on_progress=context.progress_reporter(
                    0.75, 0.875, "Uploading WebVTT lyrics"
                ),
            ),
            context.upload_artifact(
                "timedLyricsArtifactId",
                lyrics_path,
                "application/json",
                on_progress=context.progress_reporter(
                    0.875, 1, "Uploading timed lyric data"
                ),
            ),
        )
        return TranscribeOutput(
            lyrics_artifact_id=lyrics_artifact_id,
            timed_lyrics_artifact_id=timed_lyrics_artifact_id,
            content_type="text/vtt", model=ASR_MODEL, language=language,
        )
    finally:
        shutil.rmtree(directory, ignore_errors=True)


@worker.activity(align_lyrics)
async def align_lyrics_activity(
    context: ActivityContext,
    activity: AlignLyricsInput,
) -> AlignLyricsOutput:
    directory = WORK_DIR / f"{context.info.activity_id}-{context.info.attempt}"
    input_path = directory / "vocals.flac"
    alignment_input_path = directory / "alignment-input.json"
    lyrics_path = directory / "timed-lyrics.json"
    directory.mkdir(parents=True, exist_ok=True)
    try:
        await context.report_progress(0, "Downloading vocal stem")
        await download(
            activity.audio_url,
            input_path,
            context.progress_reporter(0, 0.25, "Downloading vocal stem"),
        )
        write_text_atomic(
            alignment_input_path,
            json.dumps(
                {
                    "lines": activity.lines,
                    "lineStarts": activity.line_starts,
                    "lineEnds": activity.line_ends,
                },
                ensure_ascii=False,
            )
            + "\n",
        )
        await context.report_progress(0.25, "Preparing alignment")
        language = await run_alignment(
            context,
            input_path,
            alignment_input_path,
            lyrics_path,
        )
        await context.report_progress(0.75, "Uploading aligned lyrics")
        if lyrics_path.stat().st_size > MAX_BYTES:
            raise ValueError("Output exceeds MAX_MEDIA_BYTES")
        timed_lyrics_artifact_id = await context.upload_artifact(
            "timedLyricsArtifactId",
            lyrics_path,
            "application/json",
            on_progress=context.progress_reporter(
                0.75, 1, "Uploading word-timed lyrics"
            ),
        )
        return AlignLyricsOutput(
            timed_lyrics_artifact_id=timed_lyrics_artifact_id,
            content_type="application/json",
            model=ALIGNER_MODEL,
            language=language,
        )
    finally:
        shutil.rmtree(directory, ignore_errors=True)


@asynccontextmanager
async def lifespan(app: FastAPI):
    try:
        async with worker.lifespan(app):
            yield
    finally:
        await inference_runtime.stop()


cleanup_stale_work(WORK_DIR)
app = FastAPI(title="Partyroom lyrics worker", lifespan=lifespan)


@app.get("/health")
async def health() -> dict[str, object]:
    return {
        **worker.health(),
        "model": ASR_MODEL,
        "aligner": ALIGNER_MODEL,
        "maxNewTokens": MAX_NEW_TOKENS,
        "chunkSeconds": CHUNK_SECONDS,
        "backend": LYRICS_BACKEND,
        "inferenceMode": "persistent" if inference_runtime.keep_warm else "managed-process",
        "inference": inference_runtime.diagnostics,
    }


@app.post("/wake", status_code=204)
async def wake(authorization: str | None = Header(default=None)) -> Response:
    if not worker.verify_bearer_token(authorization):
        raise HTTPException(status_code=401, detail="Unauthorized")
    worker.wake()
    return Response(status_code=204)
