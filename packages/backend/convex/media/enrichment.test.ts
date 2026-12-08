import { mediaActivities } from "@partyroom/media-activities";
import { afterEach, describe, expect, test, vi } from "vitest";
import { components, internal } from "../_generated/api";
import { managedWorkflow, workflowStatus } from "../activities/workflowManager";
import { cancelAssetEnrichment } from "./domain/assets";
import { mediaTest, completedArtifacts, workflowTest } from "../../test/media";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});
describe("media enrichment", () => {
  test("cancellation fences late domain writes and preserves published lyrics", async () => {
    vi.useFakeTimers();
    const t = mediaTest();
    const { assetId, enrichmentId } = await t.run(async (ctx) => {
      const now = Date.now();
      const assetId = await ctx.db.insert("mediaAssets", {
        cacheKey: "cancel",
        extractor: "test",
        sourceId: "cancel",
        state: "ready",
        finalArtifactId: "final",
        annotationsState: "processing",
        createdAt: now,
        updatedAt: now,
      });
      const enrichmentId = await ctx.db.insert("mediaEnrichments", {
        asset: assetId,
        state: "processing",
        workflowId: "workflow",
        createdAt: now,
        updatedAt: now,
      });
      return { assetId, enrichmentId };
    });
    const args = { enrichmentId, workflowId: "workflow" as any };
    await t.mutation(internal.media.enrichment.markGeneratedLyricsProcessing, args);
    const output = await completedArtifacts(t, "workflow", [
      "lyricsArtifactId",
      "timedLyricsArtifactId",
    ]);
    await t.mutation(internal.media.enrichment.recordGeneratedLyrics, {
      ...args,
      textArtifactId: output.lyricsArtifactId!,
      timedArtifactId: output.timedLyricsArtifactId!,
    });
    // A repeated start must not erase an already published track.
    await t.mutation(internal.media.enrichment.markGeneratedLyricsProcessing, args);
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      await t.run((ctx) => cancelAssetEnrichment(ctx, assetId));
    } finally {
      warning.mockRestore();
    }
    await expect(
      t.mutation(internal.media.enrichment.recordMelody, { ...args, artifactId: "late" }),
    ).rejects.toThrow("no longer current");
    const scopeId = await t.query(components.activities.artifacts.getScopeForWorkflow, {
      workflowId: "workflow",
    });
    await t.mutation(components.activities.artifacts.abandonScope, { scopeId: scopeId! });
    vi.advanceTimersByTime(1);
    await t.finishInProgressScheduledFunctions();
    const track = await t.run((ctx) =>
      ctx.db
        .query("mediaLyricTracks")
        .withIndex("by_asset_and_source", (q) => q.eq("asset", assetId).eq("source", "generated"))
        .unique(),
    );
    expect(track).toMatchObject({ state: "ready", timedArtifactId: output.timedLyricsArtifactId });
    expect(
      await t.query(components.activities.artifacts.getUrl, {
        artifactId: output.timedLyricsArtifactId!,
      }),
    ).not.toBeNull();
    expect(await t.run((ctx) => ctx.db.get(assetId))).toMatchObject({ annotationsState: "failed" });
    expect(await t.run((ctx) => ctx.db.get(enrichmentId))).toMatchObject({ state: "canceled" });
  });

  test("upgrades only line-timed LRCLIB tracks to aligned word timing", async () => {
    const t = mediaTest();
    const { enrichmentId, trackId } = await t.run(async (ctx) => {
      const now = Date.now();
      const assetId = await ctx.db.insert("mediaAssets", {
        cacheKey: "alignment-test",
        extractor: "youtube",
        sourceId: "alignment-test",
        state: "ready",
        finalArtifactId: "final",
        duration: 180,
        createdAt: now,
        updatedAt: now,
      });
      const enrichmentId = await ctx.db.insert("mediaEnrichments", {
        asset: assetId,
        workflowId: "workflow",
        state: "processing",
        createdAt: now,
        updatedAt: now,
      });
      const trackId = await ctx.db.insert("mediaLyricTracks", {
        asset: assetId,
        source: "lrclib",
        label: "LRCLIB",
        timing: "line",
        state: "ready",
        observations: [
          { time: 10, duration: 3, value: "Sing this line" },
          { time: 13, duration: 2, value: "..." },
        ],
        suggestedOffsetMs: 10_000,
        createdAt: now,
        updatedAt: now,
      });
      return { enrichmentId, trackId };
    });

    const shouldAlign = await t.query(internal.media.enrichment.shouldAlignLrclibLyrics, {
      enrichmentId,
      workflowId: "workflow" as any,
    });
    expect(shouldAlign).toBe(true);

    const { timedLyricsArtifactId } = await completedArtifacts(t, "workflow", [
      "timedLyricsArtifactId",
    ]);
    await t.mutation(internal.media.enrichment.recordAlignedLrclibLyrics, {
      enrichmentId,
      workflowId: "workflow" as any,
      timedArtifactId: timedLyricsArtifactId!,
    });

    const track = await t.run(async (ctx) => await ctx.db.get("mediaLyricTracks", trackId));
    expect(track).toMatchObject({
      timing: "word",
      timedArtifactId: timedLyricsArtifactId!,
      suggestedOffsetMs: 0,
    });
    expect(track?.observations).toBeUndefined();
  });

  test("sends line-timed lyrics from longer media to the lyrics worker", async () => {
    const t = mediaTest();
    const enrichmentId = await t.run(async (ctx) => {
      const now = Date.now();
      const assetId = await ctx.db.insert("mediaAssets", {
        cacheKey: "long-alignment-test",
        extractor: "youtube",
        sourceId: "long-alignment-test",
        state: "ready",
        finalArtifactId: "final",
        duration: 301,
        createdAt: now,
        updatedAt: now,
      });
      await ctx.db.insert("mediaLyricTracks", {
        asset: assetId,
        source: "lrclib",
        label: "LRCLIB",
        timing: "line",
        state: "ready",
        observations: [{ time: 10, duration: 3, value: "Sing this line" }],
        createdAt: now,
        updatedAt: now,
      });
      return await ctx.db.insert("mediaEnrichments", {
        asset: assetId,
        workflowId: "workflow",
        state: "processing",
        createdAt: now,
        updatedAt: now,
      });
    });

    expect(
      await t.query(internal.media.enrichment.shouldAlignLrclibLyrics, {
        enrichmentId,
        workflowId: "workflow" as any,
      }),
    ).toBe(true);
  });

  test("mediaEnrichmentV4 aligns and publishes LRCLIB before scheduling transcription", async () => {
    vi.useFakeTimers();
    vi.stubEnv("WORKER_CONVEX_CLOUD_ORIGIN", "http://backend:3210");
    const t = await workflowTest();
    const { vocalsArtifactId } = await completedArtifacts(t, "core-workflow", ["vocalsArtifactId"]);
    const { assetId, enrichmentId, lrclibTrackId } = await t.run(async (ctx) => {
      const now = Date.now();
      const assetId = await ctx.db.insert("mediaAssets", {
        cacheKey: "v4-align-first",
        extractor: "youtube",
        sourceId: "v4-align-first",
        title: "Test Track",
        duration: 180,
        state: "ready",
        finalArtifactId: "final",
        vocalsArtifactId: vocalsArtifactId!,
        annotationsState: "processing",
        createdAt: now,
        updatedAt: now,
      });
      const lrclibTrackId = await ctx.db.insert("mediaLyricTracks", {
        asset: assetId,
        source: "lrclib",
        label: "LRCLIB",
        timing: "line",
        state: "ready",
        observations: [{ time: 10, duration: 3, value: "Sing this line" }],
        createdAt: now,
        updatedAt: now,
      });
      const enrichmentId = await ctx.db.insert("mediaEnrichments", {
        workflowVersion: 2,
        asset: assetId,
        state: "queued",
        createdAt: now,
        updatedAt: now,
      });
      return { assetId, enrichmentId, lrclibTrackId };
    });

    const workflowId = await t.run(async (ctx) => {
      const id = await managedWorkflow.start(
        ctx,
        internal.media.enrichment.mediaEnrichmentV4,
        { enrichmentId },
        { onComplete: internal.media.enrichment.onComplete, context: { enrichmentId } },
      );
      await ctx.db.patch("mediaEnrichments", enrichmentId, {
        workflowId: id,
        state: "processing",
        updatedAt: Date.now(),
      });
      return id;
    });

    const tick = async () => {
      vi.advanceTimersByTime(100);
      await t.finishInProgressScheduledFunctions();
    };
    const registerArtifact = async (attemptToken: string, slot: string) => {
      const storageId = await t.action((components.activities as any).testFixture.upload, {
        body: slot,
      });
      await t.mutation(components.activities.artifacts.createUpload, { attemptToken, slot });
      return await t.mutation(components.activities.artifacts.registerUpload, {
        attemptToken,
        slot,
        storageId,
      });
    };
    const claimFromQueue = async (
      queue: "lyrics" | "annotations",
      workerId: string,
      supportedActivities: Array<{ name: string; version: number }>,
    ) =>
      await t.mutation(components.activities.activities.claim, {
        protocolVersion: 2,
        taskQueue: queue,
        workerId,
        supportedActivities,
      });

    const lyricsSupported = [
      { name: mediaActivities.alignLyrics.name, version: mediaActivities.alignLyrics.version },
      { name: mediaActivities.transcribe.name, version: mediaActivities.transcribe.version },
    ];
    const annotationsSupported = [
      { name: mediaActivities.analyzeMelody.name, version: mediaActivities.analyzeMelody.version },
      {
        name: mediaActivities.assembleAnnotations.name,
        version: mediaActivities.assembleAnnotations.version,
      },
    ];

    let firstLyricsLease = null;
    let melodyLease = null;
    for (let i = 0; i < 60 && (!firstLyricsLease || !melodyLease); i++) {
      await tick();
      if (!firstLyricsLease) {
        firstLyricsLease = await claimFromQueue("lyrics", "lyrics-worker-1", lyricsSupported);
      }
      if (!melodyLease) {
        melodyLease = await claimFromQueue(
          "annotations",
          "annotations-worker-1",
          annotationsSupported,
        );
      }
    }

    // Alignment must be claimed first, and transcription must not even be queued yet.
    expect(firstLyricsLease?.activityType).toBe(mediaActivities.alignLyrics.name);
    expect(melodyLease?.activityType).toBe(mediaActivities.analyzeMelody.name);
    expect(await claimFromQueue("lyrics", "lyrics-worker-2", lyricsSupported)).toBeNull();

    const alignedArtifactId = await registerArtifact(
      firstLyricsLease!.attemptToken,
      "timedLyricsArtifactId",
    );
    await t.mutation(components.activities.activities.complete, {
      attemptToken: firstLyricsLease!.attemptToken,
      value: {
        timedLyricsArtifactId: alignedArtifactId,
        contentType: "application/json",
        model: "Qwen/Qwen3-ForcedAligner-0.6B",
        language: "English",
      },
    });
    const melodyArtifactId = await registerArtifact(melodyLease!.attemptToken, "artifactId");
    await t.mutation(components.activities.activities.complete, {
      attemptToken: melodyLease!.attemptToken,
      value: {
        artifactId: melodyArtifactId,
        contentType: "application/json",
        model: "swift-f0",
      },
    });

    // Wait until transcribe and assembleAnnotations are scheduled; aligned LRCLIB
    // must ALREADY be published to word timing before transcribe completes.
    let transcribeLease = null;
    let annotationsLease = null;
    for (let i = 0; i < 60 && (!transcribeLease || !annotationsLease); i++) {
      await tick();
      if (!transcribeLease) {
        transcribeLease = await claimFromQueue("lyrics", "lyrics-worker-1", lyricsSupported);
      }
      if (!annotationsLease) {
        annotationsLease = await claimFromQueue(
          "annotations",
          "annotations-worker-1",
          annotationsSupported,
        );
      }
    }
    expect(transcribeLease?.activityType).toBe(mediaActivities.transcribe.name);
    expect(annotationsLease?.activityType).toBe(mediaActivities.assembleAnnotations.name);

    const lrclibTrackBeforeTranscribe = await t.run(
      async (ctx) => await ctx.db.get("mediaLyricTracks", lrclibTrackId),
    );
    expect(lrclibTrackBeforeTranscribe).toMatchObject({
      state: "ready",
      timing: "word",
      timedArtifactId: alignedArtifactId,
      suggestedOffsetMs: 0,
    });

    const lyricsArtifactId = await registerArtifact(
      transcribeLease!.attemptToken,
      "lyricsArtifactId",
    );
    const timedLyricsArtifactId = await registerArtifact(
      transcribeLease!.attemptToken,
      "timedLyricsArtifactId",
    );
    await t.mutation(components.activities.activities.complete, {
      attemptToken: transcribeLease!.attemptToken,
      value: {
        lyricsArtifactId,
        timedLyricsArtifactId,
        contentType: "text/vtt",
        model: "Qwen/Qwen3-ASR-0.6B",
        language: "English",
      },
    });

    const annotationsArtifactId = await registerArtifact(
      annotationsLease!.attemptToken,
      "annotationsArtifactId",
    );
    const midiArtifactId = await registerArtifact(annotationsLease!.attemptToken, "midiArtifactId");
    const musicXmlArtifactId = await registerArtifact(
      annotationsLease!.attemptToken,
      "musicXmlArtifactId",
    );
    await t.mutation(components.activities.activities.complete, {
      attemptToken: annotationsLease!.attemptToken,
      value: {
        annotationsArtifactId,
        midiArtifactId,
        musicXmlArtifactId,
        contentType: "application/json",
      },
    });

    for (let i = 0; i < 60; i++) {
      await tick();
      if ((await t.run((ctx) => workflowStatus(ctx, workflowId))).type === "completed") break;
    }

    expect(await t.run((ctx) => workflowStatus(ctx, workflowId))).toMatchObject({
      type: "completed",
    });
    expect(await t.run((ctx) => ctx.db.get("mediaEnrichments", enrichmentId))).toMatchObject({
      state: "ready",
    });
    const generated = await t.run((ctx) =>
      ctx.db
        .query("mediaLyricTracks")
        .withIndex("by_asset_and_source", (q) => q.eq("asset", assetId).eq("source", "generated"))
        .unique(),
    );
    expect(generated).toMatchObject({
      state: "ready",
      textArtifactId: lyricsArtifactId,
      timedArtifactId: timedLyricsArtifactId,
    });
    const steps = await t.run((ctx) => managedWorkflow.getProgress(ctx, workflowId));
    expect(steps.find((step) => step.key === "alignLyrics")).toMatchObject({ state: "completed" });
    expect(steps.find((step) => step.key === "transcribe")).toMatchObject({ state: "completed" });
    expect(steps.find((step) => step.key === "suggestLyricOffset")).toMatchObject({
      state: "skipped",
    });
    expect(steps.find((step) => step.key === "assembleAnnotations")).toMatchObject({
      state: "completed",
    });
  });
});
