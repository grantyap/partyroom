import fc from "fast-check";
import { describe, expect, test } from "vitest";
import type { Id } from "./_generated/dataModel";
import {
  assertPlaybackInvariants,
  createInitialPlayback,
  currentItem,
  isPlaying,
  MAX_QUEUE_ITEMS,
  transitionPlayback,
  type PlaybackEffect,
  type PlaybackEvent,
  type PlaybackRecord,
  type QueueItem,
  type ReadyItemTemplate,
} from "./playbackState";
import { roomErrorCodes } from "./roomErrors";

const MEDIA_IDS = [
  "media_a" as Id<"roomMedia">,
  "media_b" as Id<"roomMedia">,
  "media_c" as Id<"roomMedia">,
  "media_d" as Id<"roomMedia">,
];

const ASSET_IDS = [
  "asset_a" as Id<"mediaAssets">,
  "asset_b" as Id<"mediaAssets">,
  "asset_c" as Id<"mediaAssets">,
  "asset_d" as Id<"mediaAssets">,
];

function makeReadyTemplate(mediaIndex: number, durationSeconds: number | null): ReadyItemTemplate {
  return {
    roomMedia: MEDIA_IDS[mediaIndex]!,
    kind: "ready",
    asset: ASSET_IDS[mediaIndex]!,
    title: `Song ${mediaIndex}`,
    durationSeconds,
    finalArtifactId: `artifact_${mediaIndex}`,
  };
}

type FuzzAction =
  | { kind: "advanceTime"; deltaMs: number }
  | {
      kind: "enqueue";
      mediaIndex: number;
      itemKind: "processing" | "ready" | "failed";
      durationSeconds: number | null;
    }
  | {
      kind: "updateTiming";
      useCurrentKey: boolean;
      position?: number;
      velocity?: 0 | 1;
      playStartDelayMs?: number;
    }
  | { kind: "transpose"; useCurrentKey: boolean; semitones: number }
  | { kind: "advance"; useCurrentKey: boolean; requirePlaying: boolean; staleRevision: boolean }
  | { kind: "remove"; index: number; staleKey: boolean }
  | { kind: "reorder"; fromIndex: number; toIndex: number | null; staleKey: boolean }
  | { kind: "mediaReady"; mediaIndex: number; durationSeconds: number | null }
  | { kind: "mediaFailed"; mediaIndex: boolean | number; hasFallback: boolean }
  | { kind: "requeueFailedMedia"; mediaIndex: number }
  | { kind: "markOccupied" }
  | { kind: "markEmpty" }
  | { kind: "pauseIfEmpty"; staleGeneration: boolean }
  | { kind: "fireScheduled"; index: number };

const actionArbitrary: fc.Arbitrary<FuzzAction> = fc.oneof(
  { weight: 3, arbitrary: fc.record({ kind: fc.constant("advanceTime"), deltaMs: fc.integer({ min: 0, max: 60_000 }) }) },
  {
    weight: 6,
    arbitrary: fc.record({
      kind: fc.constant("enqueue"),
      mediaIndex: fc.integer({ min: 0, max: MEDIA_IDS.length - 1 }),
      itemKind: fc.constantFrom("processing" as const, "ready" as const, "failed" as const),
      durationSeconds: fc.option(fc.integer({ min: 1, max: 300 }), { nil: null }),
    }),
  },
  {
    weight: 4,
    arbitrary: fc.record({
      kind: fc.constant("updateTiming"),
      useCurrentKey: fc.boolean(),
      position: fc.option(fc.integer({ min: 0, max: 300 }), { nil: undefined }),
      velocity: fc.option(fc.constantFrom(0 as const, 1 as const), { nil: undefined }),
      playStartDelayMs: fc.option(fc.integer({ min: 0, max: 2_000 }), { nil: undefined }),
    }),
  },
  {
    weight: 3,
    arbitrary: fc.record({
      kind: fc.constant("transpose"),
      useCurrentKey: fc.boolean(),
      semitones: fc.integer({ min: -6, max: 6 }),
    }),
  },
  {
    weight: 4,
    arbitrary: fc.record({
      kind: fc.constant("advance"),
      useCurrentKey: fc.boolean(),
      requirePlaying: fc.boolean(),
      staleRevision: fc.boolean(),
    }),
  },
  {
    weight: 3,
    arbitrary: fc.record({
      kind: fc.constant("remove"),
      index: fc.integer({ min: 0, max: 10 }),
      staleKey: fc.boolean(),
    }),
  },
  {
    weight: 3,
    arbitrary: fc.record({
      kind: fc.constant("reorder"),
      fromIndex: fc.integer({ min: 0, max: 10 }),
      toIndex: fc.option(fc.integer({ min: 0, max: 10 }), { nil: null }),
      staleKey: fc.boolean(),
    }),
  },
  {
    weight: 4,
    arbitrary: fc.record({
      kind: fc.constant("mediaReady"),
      mediaIndex: fc.integer({ min: 0, max: MEDIA_IDS.length - 1 }),
      durationSeconds: fc.option(fc.integer({ min: 1, max: 300 }), { nil: null }),
    }),
  },
  {
    weight: 3,
    arbitrary: fc.record({
      kind: fc.constant("mediaFailed"),
      mediaIndex: fc.integer({ min: 0, max: MEDIA_IDS.length - 1 }),
      hasFallback: fc.boolean(),
    }),
  },
  {
    weight: 2,
    arbitrary: fc.record({
      kind: fc.constant("requeueFailedMedia"),
      mediaIndex: fc.integer({ min: 0, max: MEDIA_IDS.length - 1 }),
    }),
  },
  { weight: 3, arbitrary: fc.constant({ kind: "markOccupied" as const }) },
  { weight: 3, arbitrary: fc.constant({ kind: "markEmpty" as const }) },
  {
    weight: 3,
    arbitrary: fc.record({
      kind: fc.constant("pauseIfEmpty"),
      staleGeneration: fc.boolean(),
    }),
  },
  {
    weight: 4,
    arbitrary: fc.record({
      kind: fc.constant("fireScheduled"),
      index: fc.integer({ min: 0, max: 10 }),
    }),
  },
);

function queueSignature(record: PlaybackRecord): string {
  return record.state.queue.map((item) => `${item.key}:${item.kind}`).join("|");
}

describe("playback state machine invariants", () => {
  test("preserves all room playback invariants across arbitrary interleaved event sequences", () => {
    fc.assert(
      fc.property(fc.array(actionArbitrary, { minLength: 1, maxLength: 60 }), (actions) => {
        let now = 1_700_000_000_000;
        let nextKeyId = 1;
        const initial = createInitialPlayback(now);
        let record: PlaybackRecord = initial.record;
        const scheduledTimers: Array<
          Extract<PlaybackEffect, { kind: "scheduleAdvance" | "schedulePauseIfEmpty" }>
        > = [];

        assertPlaybackInvariants(record);

        const dispatch = (event: PlaybackEvent) => {
          const prev = record;
          const result = transitionPlayback(prev, event, now);

          if (!result.ok) {
            if (event.kind === "remove") {
              expect(result.error.code).toBe(roomErrorCodes.QUEUE_ITEM_NOT_FOUND);
            } else if (event.kind === "enqueue") {
              expect(result.error.code).toBe(roomErrorCodes.QUEUE_FULL);
            } else {
              throw new Error(`Unexpected error for ${event.kind}: ${result.error.code}`);
            }
            return;
          }

          record = result.record;
          assertPlaybackInvariants(record);

          // Monotonic revisions and occupancy generation
          expect(record.revision).toBeGreaterThanOrEqual(prev.revision);
          expect(record.queueRevision).toBeGreaterThanOrEqual(prev.queueRevision);
          expect(record.state.occupancyGeneration).toBeGreaterThanOrEqual(
            prev.state.occupancyGeneration,
          );

          // Any current song change bumps transport revision
          if (currentItem(record.state)?.key !== currentItem(prev.state)?.key) {
            expect(record.revision).toBe(prev.revision + 1);
          }

          // Any queue composition/order change bumps queueRevision
          if (queueSignature(record) !== queueSignature(prev)) {
            expect(record.queueRevision).toBe(prev.queueRevision + 1);
          }

          // Transposition never mutates revision, queueRevision, or scheduled timers
          if (event.kind === "transpose") {
            expect(record.revision).toBe(prev.revision);
            expect(record.queueRevision).toBe(prev.queueRevision);
            expect(result.effects).toEqual([]);
          }

          // Requeue never changes revision or degrades ready items
          if (event.kind === "requeueFailedMedia") {
            expect(record.revision).toBe(prev.revision);
            for (let i = 0; i < prev.state.queue.length; i++) {
              if (prev.state.queue[i]!.kind === "ready") {
                expect(record.state.queue[i]!.kind).toBe("ready");
              }
            }
          }

          // Failed reprocessing with fallback never produces a failed item for that roomMediaId
          if (event.kind === "mediaFailed" && event.fallbackReadyTemplate) {
            for (const item of record.state.queue) {
              if (item.roomMedia === event.roomMediaId) {
                expect(item.kind).toBe("ready");
              }
            }
          }

          // Paused reason survives empty <-> occupied transitions
          if (event.kind === "markEmpty" && prev.state.kind === "occupiedPaused") {
            expect(record.state.kind).toBe("empty");
            if (record.state.kind === "empty") {
              expect(record.state.transport.kind).toBe("paused");
              if (record.state.transport.kind === "paused") {
                expect(record.state.transport.reason).toBe(prev.state.reason);
              }
            }
          }
          if (
            event.kind === "markOccupied" &&
            prev.state.kind === "empty" &&
            prev.state.transport.kind === "paused"
          ) {
            expect(record.state.kind).toBe("occupiedPaused");
            if (record.state.kind === "occupiedPaused") {
              expect(record.state.reason).toBe(prev.state.transport.reason);
            }
          }

          // Record scheduled timers so future steps can fire them (including when stale!)
          for (const effect of result.effects) {
            if (effect.kind === "scheduleAdvance" || effect.kind === "schedulePauseIfEmpty") {
              scheduledTimers.push(effect);
            }
          }
        };

        for (const action of actions) {
          switch (action.kind) {
            case "advanceTime":
              now += action.deltaMs;
              break;
            case "enqueue": {
              const key = `k_${nextKeyId++}`;
              const base = {
                key,
                roomMedia: MEDIA_IDS[action.mediaIndex]!,
                addedBy: "user_1",
                createdAt: now,
              };
              const item: QueueItem =
                action.itemKind === "ready"
                  ? { ...base, ...makeReadyTemplate(action.mediaIndex, action.durationSeconds) }
                  : action.itemKind === "failed"
                    ? { ...base, kind: "failed", message: "boom" }
                    : { ...base, kind: "processing" };
              dispatch({ kind: "enqueue", item });
              break;
            }
            case "updateTiming": {
              const position =
                action.position === undefined && action.velocity === undefined ? 0 : action.position;
              const current = currentItem(record.state);
              dispatch({
                kind: "updateTiming",
                currentKey: action.useCurrentKey && current ? current.key : "stale-key",
                update: {
                  ...(position !== undefined ? { position } : {}),
                  ...(action.velocity !== undefined ? { velocity: action.velocity } : {}),
                },
                playStartDelayMs: action.playStartDelayMs,
              });
              break;
            }
            case "transpose": {
              const current = currentItem(record.state);
              dispatch({
                kind: "transpose",
                currentKey: action.useCurrentKey && current ? current.key : "stale-key",
                semitones: action.semitones,
              });
              break;
            }
            case "advance": {
              const current = currentItem(record.state);
              dispatch({
                kind: "advance",
                currentKey: action.useCurrentKey && current ? current.key : "stale-key",
                requirePlaying: action.requirePlaying,
                expectedRevision: action.staleRevision
                  ? Math.max(0, record.revision - 1)
                  : record.revision,
              });
              break;
            }
            case "remove": {
              const queue = record.state.queue;
              const target =
                !action.staleKey && queue.length > 0
                  ? queue[action.index % queue.length]!.key
                  : "missing-key";
              dispatch({ kind: "remove", queueItemKey: target });
              break;
            }
            case "reorder": {
              const queue = record.state.queue;
              const moving =
                !action.staleKey && queue.length > 0
                  ? queue[action.fromIndex % queue.length]!.key
                  : "missing-key";
              const beforeItemKey =
                action.toIndex === null || queue.length === 0
                  ? null
                  : queue[action.toIndex % queue.length]!.key;
              dispatch({ kind: "reorder", queueItemKey: moving, beforeItemKey });
              break;
            }
            case "mediaReady":
              dispatch({
                kind: "mediaReady",
                roomMediaId: MEDIA_IDS[action.mediaIndex]!,
                readyTemplate: makeReadyTemplate(action.mediaIndex, action.durationSeconds),
              });
              break;
            case "mediaFailed": {
              const mediaIndex = typeof action.mediaIndex === "number" ? action.mediaIndex : 0;
              dispatch({
                kind: "mediaFailed",
                roomMediaId: MEDIA_IDS[mediaIndex]!,
                message: "processing failed",
                fallbackReadyTemplate: action.hasFallback ? makeReadyTemplate(mediaIndex, 120) : null,
              });
              break;
            }
            case "requeueFailedMedia":
              dispatch({
                kind: "requeueFailedMedia",
                roomMediaId: MEDIA_IDS[action.mediaIndex]!,
              });
              break;
            case "markOccupied":
              dispatch({ kind: "markOccupied" });
              break;
            case "markEmpty":
              dispatch({ kind: "markEmpty" });
              break;
            case "pauseIfEmpty":
              dispatch({
                kind: "pauseIfEmpty",
                occupancyGeneration: action.staleGeneration
                  ? Math.max(0, record.state.occupancyGeneration - 1)
                  : record.state.occupancyGeneration,
              });
              break;
            case "fireScheduled": {
              if (scheduledTimers.length === 0) break;
              const timer = scheduledTimers[action.index % scheduledTimers.length]!;
              if (timer.kind === "scheduleAdvance") {
                const stale =
                  timer.expectedRevision !== record.revision ||
                  currentItem(record.state)?.key !== timer.currentKey ||
                  !isPlaying(record.state);
                const prev = record;
                const result = transitionPlayback(
                  prev,
                  {
                    kind: "advance",
                    currentKey: timer.currentKey,
                    expectedRevision: timer.expectedRevision,
                    requirePlaying: true,
                  },
                  now,
                );
                expect(result.ok).toBe(true);
                if (result.ok && stale) {
                  expect(result.changed).toBe(false);
                }
                if (result.ok) {
                  record = result.record;
                  assertPlaybackInvariants(record);
                }
              } else {
                const stale =
                  record.state.kind !== "empty" ||
                  record.state.occupancyGeneration !== timer.occupancyGeneration ||
                  record.state.transport.kind !== "playing";
                const prev = record;
                const result = transitionPlayback(
                  prev,
                  { kind: "pauseIfEmpty", occupancyGeneration: timer.occupancyGeneration },
                  now,
                );
                expect(result.ok).toBe(true);
                if (result.ok && stale) {
                  expect(result.changed).toBe(false);
                }
                if (result.ok) {
                  record = result.record;
                  assertPlaybackInvariants(record);
                }
              }
              break;
            }
          }
        }
      }),
      { numRuns: 300 },
    );
  });

  test("markOccupied bumps both revision and queueRevision when promoting a queued ready song", () => {
    const now = 10_000;
    let record = createInitialPlayback(now).record;
    const enqueued = transitionPlayback(
      record,
      {
        kind: "enqueue",
        item: {
          key: "song-1",
          addedBy: "owner",
          createdAt: now,
          ...makeReadyTemplate(0, 180),
        },
      },
      now,
    );
    expect(enqueued.ok).toBe(true);
    if (!enqueued.ok) return;
    record = enqueued.record;
    expect(record.revision).toBe(0);
    expect(record.queueRevision).toBe(1);

    const occupied = transitionPlayback(record, { kind: "markOccupied" }, now + 500);
    expect(occupied.ok).toBe(true);
    if (!occupied.ok) return;
    expect(occupied.record.revision).toBe(1);
    expect(occupied.record.queueRevision).toBe(2);
    expect(occupied.record.state.kind).toBe("occupiedPlaying");
    expect(occupied.effects.some((effect) => effect.kind === "scheduleAdvance")).toBe(true);
  });

  test("markEmpty preserves room_empty pause reason across join-without-resume and leave", () => {
    const now = 10_000;
    let record = createInitialPlayback(now).record;
    const step = (event: PlaybackEvent, at: number) => {
      const res = transitionPlayback(record, event, at);
      expect(res.ok).toBe(true);
      if (!res.ok) throw new Error(res.error.message);
      record = res.record;
    };

    step({ kind: "markOccupied" }, now);
    step(
      {
        kind: "enqueue",
        item: { key: "k1", addedBy: "owner", createdAt: now, ...makeReadyTemplate(0, 120) },
      },
      now,
    );
    step({ kind: "markEmpty" }, now + 1_000);
    step({ kind: "pauseIfEmpty", occupancyGeneration: record.state.occupancyGeneration }, now + 16_000);
    step({ kind: "markOccupied" }, now + 20_000);
    expect(record.state).toMatchObject({ kind: "occupiedPaused", reason: "room_empty" });

    step({ kind: "markEmpty" }, now + 25_000);
    expect(record.state).toMatchObject({
      kind: "empty",
      transport: { kind: "paused", reason: "room_empty" },
    });
  });

  test("returns typed errors for full queue, missing queue item, invalid timing, and invalid transpose", () => {
    const now = 10_000;
    let record = createInitialPlayback(now).record;
    for (let i = 0; i < MAX_QUEUE_ITEMS; i++) {
      const res = transitionPlayback(
        record,
        {
          kind: "enqueue",
          item: { key: `k_${i}`, roomMedia: MEDIA_IDS[0]!, addedBy: "owner", createdAt: now, kind: "processing" },
        },
        now,
      );
      expect(res.ok).toBe(true);
      if (res.ok) record = res.record;
    }

    const full = transitionPlayback(
      record,
      {
        kind: "enqueue",
        item: { key: "overflow", roomMedia: MEDIA_IDS[0]!, addedBy: "owner", createdAt: now, kind: "processing" },
      },
      now,
    );
    expect(full).toEqual({
      ok: false,
      error: { code: roomErrorCodes.QUEUE_FULL, message: "The queue is full" },
    });

    const missing = transitionPlayback(record, { kind: "remove", queueItemKey: "does-not-exist" }, now);
    expect(missing).toEqual({
      ok: false,
      error: { code: roomErrorCodes.QUEUE_ITEM_NOT_FOUND, message: "Queue item not found" },
    });

    const badTiming = transitionPlayback(
      record,
      { kind: "updateTiming", currentKey: "any", update: { velocity: 2 } },
      now,
    );
    expect(badTiming.ok).toBe(false);
    if (!badTiming.ok) expect(badTiming.error.code).toBe(roomErrorCodes.INVALID_TIMING_UPDATE);

    const badTranspose = transitionPlayback(
      record,
      { kind: "transpose", currentKey: "any", semitones: 9 },
      now,
    );
    expect(badTranspose.ok).toBe(false);
    if (!badTranspose.ok) expect(badTranspose.error.code).toBe(roomErrorCodes.INVALID_TRANSPOSITION);
  });
});
