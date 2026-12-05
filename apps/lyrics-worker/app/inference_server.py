"""Persistent lyrics transcription and alignment subprocess with a JSON-lines protocol."""

from __future__ import annotations

import json
import os
import sys
import threading
import traceback
from pathlib import Path
from typing import Any

from .aligner import ForcedAligner, create_aligner
from .alignment import align_to_artifact, alignment_lines_from_arrays
from .language import detect_alignment_language
from .settings import positive_int_setting
from .transcriber import Transcriber, create_transcriber
from .transcription import transcribe_to_artifacts


def _emit(stream: Any, payload: dict[str, Any]) -> None:
    stream.write(json.dumps(payload, ensure_ascii=False) + "\n")
    stream.flush()


class LyricsSession:
    def __init__(
        self,
        *,
        backend: str,
        asr_model: str,
        aligner_model: str,
        max_new_tokens: int,
        chunk_seconds: int,
        device: str,
    ) -> None:
        self.backend = backend
        self.asr_model = asr_model
        self.aligner_model = aligner_model
        self.max_new_tokens = max_new_tokens
        self.chunk_seconds = chunk_seconds
        self.device = device
        self._transcriber: Transcriber | None = None
        self._aligner: ForcedAligner | None = None

    def _get_transcriber(self, emit_stage: Any) -> Transcriber:
        if self._transcriber is None:
            emit_stage("loadingModel")
            self._transcriber = create_transcriber(
                self.backend,
                asr_model=self.asr_model,
                aligner_model=self.aligner_model,
                max_new_tokens=self.max_new_tokens,
                device=self.device,
            )
        return self._transcriber

    def _get_aligner(self, emit_stage: Any) -> ForcedAligner:
        if self._aligner is None:
            emit_stage("loadingModel")
            self._aligner = create_aligner(
                self.backend,
                model=self.aligner_model,
                device=self.device,
            )
        return self._aligner

    def handle_request(self, request: dict[str, Any], protocol_output: Any) -> None:
        request_type = request.get("type")

        def emit_stage(stage: str) -> None:
            _emit(protocol_output, {"type": "stage", "stage": stage})

        if request_type == "transcribe":
            transcriber = self._get_transcriber(emit_stage)
            language = transcribe_to_artifacts(
                Path(request["inputPath"]),
                Path(request["vttPath"]),
                Path(request["lyricsPath"]),
                threading.Event(),
                transcriber=transcriber,
                asr_model=self.asr_model,
                aligner_model=self.aligner_model,
                chunk_seconds=self.chunk_seconds,
                chunk_completed=lambda completed, total: _emit(
                    protocol_output,
                    {"type": "progress", "completed": completed, "total": total},
                ),
                stage_changed=emit_stage,
            )
            _emit(protocol_output, {"type": "complete", "language": language})
            return

        if request_type == "align":
            alignment_input = json.loads(
                Path(request["alignmentInputPath"]).read_text(encoding="utf-8")
            )
            lines = alignment_lines_from_arrays(
                alignment_input["lines"],
                alignment_input["lineStarts"],
                alignment_input["lineEnds"],
            )
            transcript = "\n".join(line.text for line in lines)
            emit_stage("detectingLanguage")
            language = detect_alignment_language(transcript)
            aligner = self._get_aligner(emit_stage)
            align_to_artifact(
                Path(request["audioPath"]),
                Path(request["lyricsPath"]),
                lines,
                language,
                threading.Event(),
                aligner=aligner,
                aligner_model=self.aligner_model,
                chunk_completed=lambda completed, total: _emit(
                    protocol_output,
                    {
                        "type": "progress",
                        "stage": "alignedChunk",
                        "completed": completed,
                        "total": total,
                    },
                ),
                stage_changed=emit_stage,
            )
            _emit(protocol_output, {"type": "complete", "language": language})
            return

        raise ValueError(f"Unsupported request type: {request_type}")


def main() -> None:
    protocol_output = sys.stdout
    sys.stdout = sys.stderr

    backend = os.getenv("LYRICS_BACKEND", "pytorch")
    asr_model = os.getenv("LYRICS_ASR_MODEL", "Qwen/Qwen3-ASR-0.6B")
    aligner_model = os.getenv("LYRICS_ALIGNER_MODEL", "Qwen/Qwen3-ForcedAligner-0.6B")
    max_new_tokens = positive_int_setting("LYRICS_MAX_NEW_TOKENS", 1024)
    chunk_seconds = positive_int_setting("LYRICS_CHUNK_SECONDS", 60)
    device = os.getenv("LYRICS_DEVICE", "auto")

    session = LyricsSession(
        backend=backend,
        asr_model=asr_model,
        aligner_model=aligner_model,
        max_new_tokens=max_new_tokens,
        chunk_seconds=chunk_seconds,
        device=device,
    )
    _emit(
        protocol_output,
        {
            "type": "ready",
            "backend": backend,
            "device": device,
            "asrModel": asr_model,
            "alignerModel": aligner_model,
        },
    )

    for raw_line in sys.stdin:
        line = raw_line.strip()
        if not line:
            continue
        try:
            request = json.loads(line)
            session.handle_request(request, protocol_output)
        except Exception as exc:
            _emit(
                protocol_output,
                {
                    "type": "error",
                    "message": str(exc),
                    "traceback": traceback.format_exc(),
                },
            )


if __name__ == "__main__":
    main()
