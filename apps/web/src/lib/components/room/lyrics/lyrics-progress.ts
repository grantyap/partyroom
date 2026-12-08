import { statusLabel, stepTimingLabel } from "../media-format";
import type { MediaStep, RoomMediaItem } from "../types";

export type LyricsGenerationProgress = {
  heading: string;
  detail: string;
  progress: number | null;
  elapsed: string | null;
  statusLabel: string | null;
};

export type LyricsAlignmentProgress = {
  progress: number;
  detail: string;
  state: "queued" | "running";
};

function clampPercent(progress: number) {
  if (!Number.isFinite(progress)) return 0;
  return Math.round(Math.min(1, Math.max(0, progress)) * 100);
}

function isEnrichmentActive(enrichmentState: RoomMediaItem["enrichmentState"] | undefined) {
  return enrichmentState === "queued" || enrichmentState === "processing";
}

export function getLyricsGenerationProgress(
  enrichmentState: RoomMediaItem["enrichmentState"] | undefined,
  steps: ReadonlyArray<MediaStep>,
  currentTime: number,
): LyricsGenerationProgress | null {
  if (!isEnrichmentActive(enrichmentState)) return null;

  const step = steps.find((candidate) => candidate.kind === "transcribe");
  if (!step) {
    return {
      heading: "Generating synced lyrics…",
      detail: "Waiting for a lyrics worker…",
      progress: null,
      elapsed: null,
      statusLabel: "Queued",
    };
  }

  if (step.state === "failed" || step.state === "canceled" || step.state === "skipped") {
    return null;
  }

  const elapsed = step.startedAt !== undefined ? stepTimingLabel(step, currentTime) : null;
  if (step.state === "completed") {
    return {
      heading: "Generating synced lyrics…",
      detail: "Saving synced lyrics…",
      progress: 100,
      elapsed,
      statusLabel: statusLabel(step.state),
    };
  }

  const fallbackDetail =
    step.state === "running" ? "Transcribing vocal track…" : "Waiting for a lyrics worker…";

  return {
    heading: "Generating synced lyrics…",
    detail: step.message ?? fallbackDetail,
    progress: clampPercent(step.progress),
    elapsed,
    statusLabel: statusLabel(step.state),
  };
}

export function getLyricsAlignmentProgress(
  enrichmentState: RoomMediaItem["enrichmentState"] | undefined,
  steps: ReadonlyArray<MediaStep>,
): LyricsAlignmentProgress | null {
  if (!isEnrichmentActive(enrichmentState)) return null;

  const step = steps.find((candidate) => candidate.kind === "alignLyrics");
  if (!step || (step.state !== "queued" && step.state !== "running")) return null;

  return {
    progress: clampPercent(step.progress),
    detail:
      step.message ??
      (step.state === "running"
        ? "Aligning word-level lyrics…"
        : "Waiting for word-level alignment…"),
    state: step.state,
  };
}
