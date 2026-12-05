import gc
import math
import os
import shutil
import threading
from collections.abc import Callable
from pathlib import Path
from typing import Any

import numpy as np

from .webvtt import TimedWord


class TranscriptionCancelled(Exception):
    pass


def _is_silent(chunk: np.ndarray, threshold: float) -> bool:
    if threshold <= 0.0 or chunk.size == 0:
        return False
    return float(np.max(np.abs(chunk))) < threshold


def transcribe_audio_chunks(
    model: Any,
    audio: np.ndarray,
    *,
    sample_rate: int,
    chunk_seconds: int,
    cancelled: threading.Event,
    chunk_completed: Callable[[int, int], None] | None = None,
    batch_size: int = 1,
    silence_threshold: float = 0.0,
) -> tuple[str | None, list[TimedWord]]:
    if audio.ndim != 1:
        raise ValueError("Expected mono audio")
    samples_per_chunk = sample_rate * chunk_seconds
    starts = list(range(0, max(1, len(audio)), samples_per_chunk))
    total_chunks = len(starts)
    language: str | None = None
    words: list[TimedWord] = []
    effective_batch = max(1, batch_size)
    completed = 0

    def append_result(start_sample: int, result: Any) -> None:
        nonlocal language
        offset = start_sample / sample_rate
        words.extend(
            TimedWord(
                text=str(getattr(item, "text", "")),
                start=offset + float(getattr(item, "start_time", 0)),
                end=offset + float(getattr(item, "end_time", 0)),
            )
            for item in (result.time_stamps or [])
        )
        if result.language and not language:
            language = str(result.language)

    # First pass: transcribe the first non-silent chunk alone to detect language.
    index = 0
    while index < total_chunks:
        if cancelled.is_set():
            raise TranscriptionCancelled("Transcription was cancelled")
        start_sample = starts[index]
        chunk = audio[start_sample : start_sample + samples_per_chunk]
        if _is_silent(chunk, silence_threshold):
            completed += 1
            if chunk_completed is not None:
                chunk_completed(completed, total_chunks)
            index += 1
            continue
        result = model.transcribe(
            audio=(chunk, sample_rate),
            language=language,
            return_time_stamps=True,
        )[0]
        if cancelled.is_set():
            raise TranscriptionCancelled("Transcription was cancelled")
        append_result(start_sample, result)
        completed += 1
        if chunk_completed is not None:
            chunk_completed(completed, total_chunks)
        del result, chunk
        index += 1
        if effective_batch > 1:
            break

    # Remaining chunks: batch non-silent chunks when batch_size > 1.
    while index < total_chunks:
        if cancelled.is_set():
            raise TranscriptionCancelled("Transcription was cancelled")
        if effective_batch == 1:
            start_sample = starts[index]
            chunk = audio[start_sample : start_sample + samples_per_chunk]
            if _is_silent(chunk, silence_threshold):
                completed += 1
                if chunk_completed is not None:
                    chunk_completed(completed, total_chunks)
                index += 1
                continue
            result = model.transcribe(
                audio=(chunk, sample_rate),
                language=language,
                return_time_stamps=True,
            )[0]
            if cancelled.is_set():
                raise TranscriptionCancelled("Transcription was cancelled")
            append_result(start_sample, result)
            completed += 1
            if chunk_completed is not None:
                chunk_completed(completed, total_chunks)
            del result, chunk
            index += 1
            continue

        batch_starts: list[int] = []
        batch_audio: list[tuple[np.ndarray, int]] = []
        while index < total_chunks and len(batch_audio) < effective_batch:
            start_sample = starts[index]
            chunk = audio[start_sample : start_sample + samples_per_chunk]
            index += 1
            if _is_silent(chunk, silence_threshold):
                completed += 1
                if chunk_completed is not None:
                    chunk_completed(completed, total_chunks)
                continue
            batch_starts.append(start_sample)
            batch_audio.append((chunk, sample_rate))

        if not batch_audio:
            continue
        results = model.transcribe(
            audio=batch_audio if len(batch_audio) > 1 else batch_audio[0],
            language=language,
            return_time_stamps=True,
        )
        if cancelled.is_set():
            raise TranscriptionCancelled("Transcription was cancelled")
        for start_sample, result in zip(batch_starts, results, strict=True):
            append_result(start_sample, result)
            completed += 1
            if chunk_completed is not None:
                chunk_completed(completed, total_chunks)
        del results, batch_audio

    gc.collect()
    return language, words


def write_text_atomic(path: Path, content: str) -> None:
    temporary = path.with_name(f".{path.name}.tmp")
    try:
        temporary.write_text(content, encoding="utf-8")
        os.replace(temporary, path)
    finally:
        temporary.unlink(missing_ok=True)


def cleanup_stale_work(root: Path) -> None:
    root.mkdir(parents=True, exist_ok=True)
    for entry in root.iterdir():
        if entry.is_dir() and not entry.is_symlink():
            shutil.rmtree(entry, ignore_errors=True)
        else:
            entry.unlink(missing_ok=True)
