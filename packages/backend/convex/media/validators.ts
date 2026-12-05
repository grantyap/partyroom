import { v } from "convex/values";

export const mediaJobState = v.union(
  v.literal("queued"),
  v.literal("processing"),
  v.literal("ready"),
  v.literal("failed"),
  v.literal("canceled"),
);

export const mediaAssetState = v.union(
  v.literal("processing"),
  v.literal("ready"),
  v.literal("failed"),
);

export const annotationState = v.union(
  v.literal("processing"),
  v.literal("ready"),
  v.literal("failed"),
);

export const mediaEnrichmentState = v.union(
  v.literal("processing"),
  v.literal("ready"),
  v.literal("failed"),
  v.literal("canceled"),
);

export const lyricTrackState = v.union(
  v.literal("processing"),
  v.literal("ready"),
  v.literal("not_found"),
  v.literal("failed"),
);

export const lyricObservation = v.object({
  time: v.number(),
  duration: v.number(),
  value: v.string(),
});

export const lyricTrackMetadata = v.object({
  providerId: v.optional(v.string()),
  trackName: v.optional(v.string()),
  artistName: v.optional(v.string()),
  albumName: v.optional(v.string()),
  format: v.optional(v.string()),
});

export const coreMediaOperationKind = v.union(
  v.literal("resolve"),
  v.literal("download"),
  v.literal("ingest"),
  v.literal("extractAudio"),
  v.literal("separate"),
  v.literal("mux"),
);

export const mediaEnrichmentOperationKind = v.union(
  v.literal("transcribe"),
  v.literal("alignLyrics"),
  v.literal("analyzeMelody"),
  v.literal("assembleAnnotations"),
);

export const mediaOperationKind = v.union(
  v.literal("resolve"),
  v.literal("download"),
  v.literal("ingest"),
  v.literal("extractAudio"),
  v.literal("separate"),
  v.literal("transcribe"),
  v.literal("alignLyrics"),
  v.literal("analyzeMelody"),
  v.literal("assembleAnnotations"),
  v.literal("mux"),
);

export type CoreMediaOperationKind =
  | "resolve"
  | "download"
  | "ingest"
  | "extractAudio"
  | "separate"
  | "mux";

export type MediaEnrichmentOperationKind =
  | "transcribe"
  | "alignLyrics"
  | "analyzeMelody"
  | "assembleAnnotations";

export type OperationKind = CoreMediaOperationKind | MediaEnrichmentOperationKind;

export const stageResult = v.union(
  v.object({ kind: v.literal("download"), artifactId: v.string() }),
  v.object({
    kind: v.literal("ingest"),
    videoArtifactId: v.string(),
    audioArtifactId: v.string(),
    duration: v.optional(v.number()),
  }),
  v.object({ kind: v.literal("extractAudio"), artifactId: v.string() }),
  v.object({
    kind: v.literal("separate"),
    instrumentalArtifactId: v.string(),
    vocalsArtifactId: v.string(),
  }),
  v.object({
    kind: v.literal("mux"),
    artifactId: v.string(),
    duration: v.optional(v.number()),
  }),
);
export const lrclibResult = v.union(
  v.object({ state: v.literal("processing") }),
  v.object({ state: v.literal("not_found") }),
  v.object({ state: v.literal("failed"), error: v.string() }),
  v.object({
    state: v.literal("ready"),
    timing: v.union(v.literal("word"), v.literal("line")),
    observations: v.array(lyricObservation),
    metadata: v.optional(lyricTrackMetadata),
  }),
);
