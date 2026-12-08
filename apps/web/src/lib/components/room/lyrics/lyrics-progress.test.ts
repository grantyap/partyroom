import { describe, expect, test } from "bun:test";
import { getLyricsAlignmentProgress, getLyricsGenerationProgress } from "./lyrics-progress";
import type { MediaStep } from "../types";

function makeStep(overrides: Partial<MediaStep> = {}): MediaStep {
  return {
    kind: "transcribe",
    label: "Transcribe lyrics",
    state: "running",
    progress: 0,
    ...overrides,
  };
}

describe("getLyricsGenerationProgress", () => {
  test("returns null when enrichment is not active", () => {
    expect(getLyricsGenerationProgress("ready", [makeStep()], 10_000)).toBeNull();
    expect(getLyricsGenerationProgress("failed", [makeStep()], 10_000)).toBeNull();
    expect(getLyricsGenerationProgress(null, [makeStep()], 10_000)).toBeNull();
  });

  test("falls back to queued status before transcribe step is available", () => {
    expect(getLyricsGenerationProgress("queued", [], 10_000)).toEqual({
      heading: "Generating synced lyrics…",
      detail: "Waiting for a lyrics worker…",
      progress: null,
      elapsed: null,
      statusLabel: "Queued",
    });
  });

  test("omits numeric progress while transcription is queued", () => {
    expect(
      getLyricsGenerationProgress(
        "processing",
        [makeStep({ state: "queued", progress: 0 })],
        10_000,
      ),
    ).toEqual({
      heading: "Generating synced lyrics…",
      detail: "Waiting for a lyrics worker…",
      progress: null,
      elapsed: null,
      statusLabel: "Queued",
    });
  });

  test("formats live progress, message, and elapsed time for running transcription", () => {
    expect(
      getLyricsGenerationProgress(
        "processing",
        [
          makeStep({
            state: "running",
            progress: 0.625,
            message: "Transcribed and aligned chunk 1 of 2",
            startedAt: 10_000,
          }),
        ],
        52_000,
      ),
    ).toEqual({
      heading: "Generating synced lyrics…",
      detail: "Transcribed and aligned chunk 1 of 2",
      progress: 63,
      elapsed: "00:42",
      statusLabel: "Working",
    });
  });

  test("shows saving state briefly after transcription completes", () => {
    expect(
      getLyricsGenerationProgress(
        "processing",
        [
          makeStep({
            state: "completed",
            progress: 1,
            startedAt: 10_000,
            completedAt: 40_000,
          }),
        ],
        50_000,
      ),
    ).toEqual({
      heading: "Generating synced lyrics…",
      detail: "Saving synced lyrics…",
      progress: 100,
      elapsed: "Completed in 00:30",
      statusLabel: "Done",
    });
  });

  test("returns null if transcribe step already failed or canceled", () => {
    expect(
      getLyricsGenerationProgress("processing", [makeStep({ state: "failed" })], 10_000),
    ).toBeNull();
  });
});

describe("getLyricsAlignmentProgress", () => {
  test("returns queued status without a percentage before alignment starts", () => {
    expect(
      getLyricsAlignmentProgress("processing", [
        makeStep({
          kind: "alignLyrics",
          label: "Align LRCLIB lyrics",
          state: "queued",
          progress: 0,
        }),
      ]),
    ).toEqual({
      state: "queued",
      label: "Word sync queued…",
      detail: "Waiting for word-level alignment…",
    });
  });

  test("returns active alignment progress while enrichment is processing", () => {
    expect(
      getLyricsAlignmentProgress("processing", [
        makeStep({
          kind: "alignLyrics",
          label: "Align LRCLIB lyrics",
          state: "running",
          progress: 0.65,
          message: "Aligned lyric chunk 2 of 4",
        }),
      ]),
    ).toEqual({
      progress: 65,
      detail: "Aligned lyric chunk 2 of 4",
      state: "running",
    });
  });

  test("returns null when alignLyrics is skipped or completed", () => {
    expect(
      getLyricsAlignmentProgress("processing", [
        makeStep({ kind: "alignLyrics", state: "skipped", progress: 1 }),
      ]),
    ).toBeNull();
    expect(
      getLyricsAlignmentProgress("processing", [
        makeStep({ kind: "alignLyrics", state: "completed", progress: 1 }),
      ]),
    ).toBeNull();
  });
});
