import type { Doc, Id } from "./_generated/dataModel";
import { roomErrorCodes, type RoomErrorData } from "./roomErrors";
import { EMPTY_ROOM_LIFETIME_MS } from "./rooms.schema";

export const PRESENCE_CHECK_INTERVAL_MS = 30_000;
export const EMPTY_PAUSE_GRACE_MS = 15_000;
export const MAX_QUEUE_ITEMS = 200;
export const DEFAULT_PLAY_START_DELAY_MS = 1_000;

export type PlaybackState = Doc<"roomPlayback">["state"];
export type QueueItem = Extract<
  PlaybackState,
  { kind: "empty" | "occupiedPlaying" | "occupiedPaused" }
>["queue"][number];
export type ReadyItem = Extract<QueueItem, { kind: "ready" }>;
export type NonReadyItem = Exclude<QueueItem, ReadyItem>;
export type ReadyItemTemplate = Omit<ReadyItem, "key" | "addedBy" | "createdAt">;
export type TimingUpdate = { position?: number; velocity?: number; acceleration?: number };

export type PlaybackRecord = {
  state: PlaybackState;
  revision: number;
  queueRevision: number;
};

export type PlaybackEffect =
  | {
      kind: "scheduleAdvance";
      delayMs: number;
      currentKey: string;
      expectedRevision: number;
    }
  | {
      kind: "upsertOccupancy";
      occupied: boolean;
      presenceCheckAt: number | undefined;
    }
  | {
      kind: "schedulePresenceCheck";
      delayMs: number;
      checkAt: number;
    }
  | {
      kind: "schedulePauseIfEmpty";
      delayMs: number;
      occupancyGeneration: number;
    }
  | {
      kind: "scheduleDeleteIfEmpty";
      delayMs: number;
      occupancyGeneration: number;
    };

export type PlaybackEvent =
  | {
      kind: "enqueue";
      item: QueueItem;
    }
  | {
      kind: "updateTiming";
      currentKey: string;
      update: TimingUpdate;
      playStartDelayMs?: number;
    }
  | {
      kind: "transpose";
      currentKey: string;
      semitones: number;
    }
  | {
      kind: "advance";
      currentKey: string;
      expectedRevision?: number;
      requirePlaying?: boolean;
    }
  | {
      kind: "remove";
      queueItemKey: string;
    }
  | {
      kind: "reorder";
      queueItemKey: string;
      beforeItemKey: string | null;
    }
  | {
      kind: "mediaReady";
      roomMediaId: Id<"roomMedia">;
      readyTemplate: ReadyItemTemplate;
    }
  | {
      kind: "mediaFailed";
      roomMediaId: Id<"roomMedia">;
      message: string;
      fallbackReadyTemplate: ReadyItemTemplate | null;
    }
  | {
      kind: "requeueFailedMedia";
      roomMediaId: Id<"roomMedia">;
    }
  | {
      kind: "markOccupied";
    }
  | {
      kind: "markEmpty";
    }
  | {
      kind: "pauseIfEmpty";
      occupancyGeneration: number;
    };

export type PlaybackTransitionResult =
  | {
      ok: true;
      changed: boolean;
      record: PlaybackRecord;
      effects: PlaybackEffect[];
    }
  | {
      ok: false;
      error: RoomErrorData;
    };

function isNonReadyItem(item: QueueItem): item is NonReadyItem {
  return item.kind !== "ready";
}

function assertNever(value: never): never {
  throw new Error(`Unhandled playback state or event: ${JSON.stringify(value)}`);
}

export function createInitialPlayback(now: number): {
  record: PlaybackRecord;
  effects: PlaybackEffect[];
} {
  return {
    record: {
      state: {
        kind: "empty",
        emptySince: now,
        occupancyGeneration: 0,
        transport: { kind: "idle" },
        queue: [],
      },
      revision: 0,
      queueRevision: 0,
    },
    effects: [
      {
        kind: "scheduleDeleteIfEmpty",
        delayMs: EMPTY_ROOM_LIFETIME_MS,
        occupancyGeneration: 0,
      },
    ],
  };
}

export function currentItem(state: PlaybackState): ReadyItem | null {
  switch (state.kind) {
    case "occupiedPlaying":
    case "occupiedPaused":
      return state.current;
    case "empty":
      return state.transport.kind === "idle" ? null : state.transport.current;
    case "occupiedWaiting":
      return null;
    default:
      return assertNever(state);
  }
}

export function queueItems(state: PlaybackState): readonly QueueItem[] {
  return state.queue;
}

export function activeTiming(state: PlaybackState) {
  switch (state.kind) {
    case "occupiedPlaying":
    case "occupiedPaused":
      return state;
    case "empty":
      return state.transport.kind === "idle" ? null : state.transport;
    case "occupiedWaiting":
      return null;
    default:
      return assertNever(state);
  }
}

export function isPlaying(state: PlaybackState): boolean {
  switch (state.kind) {
    case "occupiedPlaying":
      return true;
    case "empty":
      return state.transport.kind === "playing";
    case "occupiedWaiting":
    case "occupiedPaused":
      return false;
    default:
      return assertNever(state);
  }
}

export function projectedPositionMs(state: PlaybackState, now: number): number {
  const timing = activeTiming(state);
  if (!timing) return 0;
  if (!isPlaying(state)) return timing.anchorPositionMs;
  return Math.max(0, timing.anchorPositionMs + Math.max(0, now - timing.anchorUpdatedAt));
}

export function moveQueueItem<T extends { key: string }>(
  queue: readonly T[],
  queueItemKey: string,
  beforeItemKey: string | null,
): T[] | null {
  const moving = queue.find((item) => item.key === queueItemKey);
  if (!moving) return null;
  const remaining = queue.filter((item) => item.key !== queueItemKey);
  const targetIndex =
    beforeItemKey === null
      ? remaining.length
      : remaining.findIndex((item) => item.key === beforeItemKey);
  if (targetIndex < 0) return null;
  const reordered = [...remaining.slice(0, targetIndex), moving, ...remaining.slice(targetIndex)];
  if (reordered.every((item, index) => item.key === queue[index]!.key)) return null;
  return reordered;
}

function promoteReadyFromOccupiedQueue(
  meta: { occupancyGeneration: number; presenceCheckAt?: number },
  queue: readonly QueueItem[],
  now: number,
): PlaybackState {
  const readyIndex = queue.findIndex((item): item is ReadyItem => item.kind === "ready");
  if (readyIndex < 0) {
    const nonReadyQueue: NonReadyItem[] = [];
    for (const item of queue) {
      if (isNonReadyItem(item)) nonReadyQueue.push(item);
    }
    return {
      kind: "occupiedWaiting",
      occupancyGeneration: meta.occupancyGeneration,
      ...(meta.presenceCheckAt !== undefined ? { presenceCheckAt: meta.presenceCheckAt } : {}),
      queue: nonReadyQueue,
    };
  }
  const current = queue[readyIndex];
  if (!current || current.kind !== "ready") {
    throw new Error("Expected ready queue item at matched index");
  }
  return {
    kind: "occupiedPlaying",
    occupancyGeneration: meta.occupancyGeneration,
    ...(meta.presenceCheckAt !== undefined ? { presenceCheckAt: meta.presenceCheckAt } : {}),
    current,
    anchorPositionMs: 0,
    anchorUpdatedAt: now + DEFAULT_PLAY_START_DELAY_MS,
    queue: [...queue.slice(0, readyIndex), ...queue.slice(readyIndex + 1)],
  };
}

function withUpdatedQueue(
  state: PlaybackState,
  queue: readonly QueueItem[],
  now: number,
): PlaybackState {
  switch (state.kind) {
    case "occupiedWaiting":
      return promoteReadyFromOccupiedQueue(state, queue, now);
    case "empty":
      return { ...state, queue: [...queue] };
    case "occupiedPlaying":
      return { ...state, queue: [...queue] };
    case "occupiedPaused":
      return { ...state, queue: [...queue] };
    default:
      return assertNever(state);
  }
}

function advanceEffectFor(
  item: ReadyItem,
  revision: number,
  positionMs: number,
  startDelayMs: number,
): PlaybackEffect[] {
  if (item.durationSeconds === null) return [];
  return [
    {
      kind: "scheduleAdvance",
      delayMs: startDelayMs + Math.max(0, item.durationSeconds * 1_000 - positionMs),
      currentKey: item.key,
      expectedRevision: revision,
    },
  ];
}

function advanceEffectIfNewCurrent(
  previous: PlaybackState,
  next: PlaybackState,
  revision: number,
  now: number,
): PlaybackEffect[] {
  const before = currentItem(previous);
  const after = currentItem(next);
  const timing = activeTiming(next);
  if (!after || after.key === before?.key || !isPlaying(next)) return [];
  const startDelayMs = timing ? Math.max(0, timing.anchorUpdatedAt - now) : 0;
  return advanceEffectFor(after, revision, timing?.anchorPositionMs ?? 0, startDelayMs);
}

function replaceQueueMatching(
  state: PlaybackState,
  roomMediaId: Id<"roomMedia">,
  replace: (item: QueueItem) => QueueItem,
  now: number,
): PlaybackState {
  const queue = state.queue.map((item) => (item.roomMedia === roomMediaId ? replace(item) : item));
  return withUpdatedQueue(state, queue, now);
}

export function transitionPlayback(
  record: PlaybackRecord,
  event: PlaybackEvent,
  now: number,
): PlaybackTransitionResult {
  const { state } = record;

  switch (event.kind) {
    case "enqueue": {
      if (state.queue.length >= MAX_QUEUE_ITEMS) {
        return {
          ok: false,
          error: { code: roomErrorCodes.QUEUE_FULL, message: "The queue is full" },
        };
      }
      const nextState = withUpdatedQueue(state, [...state.queue, event.item], now);
      const revision =
        record.revision + (currentItem(nextState)?.key !== currentItem(state)?.key ? 1 : 0);
      return {
        ok: true,
        changed: true,
        record: {
          state: nextState,
          revision,
          queueRevision: record.queueRevision + 1,
        },
        effects: advanceEffectIfNewCurrent(state, nextState, revision, now),
      };
    }

    case "updateTiming": {
      const { update, currentKey, playStartDelayMs = DEFAULT_PLAY_START_DELAY_MS } = event;
      if (
        update.position === undefined &&
        update.velocity === undefined &&
        update.acceleration === undefined
      ) {
        return {
          ok: false,
          error: {
            code: roomErrorCodes.INVALID_TIMING_UPDATE,
            message: "A timing update must change at least one vector component",
          },
        };
      }
      if (
        update.position !== undefined &&
        (!Number.isFinite(update.position) || update.position < 0)
      ) {
        return {
          ok: false,
          error: {
            code: roomErrorCodes.INVALID_TIMING_UPDATE,
            message: "Timing position must be a finite non-negative number",
          },
        };
      }
      if (update.velocity !== undefined && update.velocity !== 0 && update.velocity !== 1) {
        return {
          ok: false,
          error: {
            code: roomErrorCodes.INVALID_TIMING_UPDATE,
            message: "Partyroom only supports timing velocity 0 or 1",
          },
        };
      }
      if (update.acceleration !== undefined && update.acceleration !== 0) {
        return {
          ok: false,
          error: {
            code: roomErrorCodes.INVALID_TIMING_UPDATE,
            message: "Partyroom only supports timing acceleration 0",
          },
        };
      }
      if (!Number.isFinite(playStartDelayMs) || playStartDelayMs < 0) {
        return {
          ok: false,
          error: {
            code: roomErrorCodes.INVALID_TIMING_UPDATE,
            message: "Playback start delay must be a finite non-negative number",
          },
        };
      }

      const current = currentItem(state);
      const timing = activeTiming(state);
      if (!current || !timing || current.key !== currentKey) {
        return { ok: true, changed: false, record, effects: [] };
      }

      const positionMs =
        update.position === undefined
          ? projectedPositionMs(state, now)
          : update.position * 1_000;
      const velocity = update.velocity ?? (isPlaying(state) ? 1 : 0);
      const startDelayMs = velocity === 1 ? playStartDelayMs : 0;
      const anchorUpdatedAt = now + startDelayMs;

      let nextState: PlaybackState;
      if (state.kind === "empty") {
        nextState = {
          ...state,
          transport:
            velocity === 1
              ? { kind: "playing", current, anchorPositionMs: positionMs, anchorUpdatedAt }
              : {
                  kind: "paused",
                  current,
                  anchorPositionMs: positionMs,
                  anchorUpdatedAt,
                  reason: "user",
                },
        };
      } else {
        const common = {
          occupancyGeneration: state.occupancyGeneration,
          ...(state.presenceCheckAt !== undefined
            ? { presenceCheckAt: state.presenceCheckAt }
            : {}),
          current,
          anchorPositionMs: positionMs,
          anchorUpdatedAt,
          queue: state.queue,
        };
        nextState =
          velocity === 1
            ? { kind: "occupiedPlaying", ...common }
            : { kind: "occupiedPaused", ...common, reason: "user" };
      }

      const revision = record.revision + 1;
      return {
        ok: true,
        changed: true,
        record: {
          state: nextState,
          revision,
          queueRevision: record.queueRevision,
        },
        effects:
          velocity === 1 ? advanceEffectFor(current, revision, positionMs, startDelayMs) : [],
      };
    }

    case "transpose": {
      if (
        !Number.isInteger(event.semitones) ||
        event.semitones < -6 ||
        event.semitones > 6
      ) {
        return {
          ok: false,
          error: {
            code: roomErrorCodes.INVALID_TRANSPOSITION,
            message: "Transposition must be a whole number from -6 to 6 semitones",
          },
        };
      }
      const current = currentItem(state);
      if (!current || current.key !== event.currentKey) {
        return { ok: true, changed: false, record, effects: [] };
      }
      const updatedCurrent: ReadyItem = { ...current, transposeSemitones: event.semitones };
      let nextState: PlaybackState;
      switch (state.kind) {
        case "occupiedPlaying":
          nextState = { ...state, current: updatedCurrent };
          break;
        case "occupiedPaused":
          nextState = { ...state, current: updatedCurrent };
          break;
        case "empty":
          if (state.transport.kind === "idle") {
            return { ok: true, changed: false, record, effects: [] };
          }
          nextState = { ...state, transport: { ...state.transport, current: updatedCurrent } };
          break;
        case "occupiedWaiting":
          return { ok: true, changed: false, record, effects: [] };
        default:
          return assertNever(state);
      }
      return {
        ok: true,
        changed: true,
        record: {
          state: nextState,
          revision: record.revision,
          queueRevision: record.queueRevision,
        },
        effects: [],
      };
    }

    case "advance": {
      const current = currentItem(state);
      if (
        (event.requirePlaying && !isPlaying(state)) ||
        (event.expectedRevision !== undefined && record.revision !== event.expectedRevision) ||
        current?.key !== event.currentKey
      ) {
        return { ok: true, changed: false, record, effects: [] };
      }

      let nextState: PlaybackState;
      if (state.kind === "empty") {
        nextState = { ...state, transport: { kind: "idle" } };
      } else {
        nextState = promoteReadyFromOccupiedQueue(state, state.queue, now);
      }

      const revision = record.revision + 1;
      return {
        ok: true,
        changed: true,
        record: {
          state: nextState,
          revision,
          queueRevision: record.queueRevision + 1,
        },
        effects: advanceEffectIfNewCurrent(state, nextState, revision, now),
      };
    }

    case "remove": {
      if (!state.queue.some((item) => item.key === event.queueItemKey)) {
        return {
          ok: false,
          error: { code: roomErrorCodes.QUEUE_ITEM_NOT_FOUND, message: "Queue item not found" },
        };
      }
      let nextState: PlaybackState;
      switch (state.kind) {
        case "occupiedWaiting":
          nextState = {
            ...state,
            queue: state.queue.filter((item) => item.key !== event.queueItemKey),
          };
          break;
        case "empty":
          nextState = {
            ...state,
            queue: state.queue.filter((item) => item.key !== event.queueItemKey),
          };
          break;
        case "occupiedPlaying":
          nextState = {
            ...state,
            queue: state.queue.filter((item) => item.key !== event.queueItemKey),
          };
          break;
        case "occupiedPaused":
          nextState = {
            ...state,
            queue: state.queue.filter((item) => item.key !== event.queueItemKey),
          };
          break;
        default:
          return assertNever(state);
      }
      return {
        ok: true,
        changed: true,
        record: {
          state: nextState,
          revision: record.revision,
          queueRevision: record.queueRevision + 1,
        },
        effects: [],
      };
    }

    case "reorder": {
      let nextState: PlaybackState | null = null;
      switch (state.kind) {
        case "occupiedWaiting": {
          const reordered = moveQueueItem(state.queue, event.queueItemKey, event.beforeItemKey);
          if (reordered) nextState = { ...state, queue: reordered };
          break;
        }
        case "empty": {
          const reordered = moveQueueItem(state.queue, event.queueItemKey, event.beforeItemKey);
          if (reordered) nextState = { ...state, queue: reordered };
          break;
        }
        case "occupiedPlaying": {
          const reordered = moveQueueItem(state.queue, event.queueItemKey, event.beforeItemKey);
          if (reordered) nextState = { ...state, queue: reordered };
          break;
        }
        case "occupiedPaused": {
          const reordered = moveQueueItem(state.queue, event.queueItemKey, event.beforeItemKey);
          if (reordered) nextState = { ...state, queue: reordered };
          break;
        }
        default:
          return assertNever(state);
      }
      if (!nextState) {
        return { ok: true, changed: false, record, effects: [] };
      }
      return {
        ok: true,
        changed: true,
        record: {
          state: nextState,
          revision: record.revision,
          queueRevision: record.queueRevision + 1,
        },
        effects: [],
      };
    }

    case "mediaReady": {
      if (!state.queue.some((item) => item.roomMedia === event.roomMediaId)) {
        return { ok: true, changed: false, record, effects: [] };
      }
      const nextState = replaceQueueMatching(
        state,
        event.roomMediaId,
        (item) => ({
          ...event.readyTemplate,
          key: item.key,
          addedBy: item.addedBy,
          createdAt: item.createdAt,
        }),
        now,
      );
      const revision =
        record.revision + (currentItem(nextState)?.key !== currentItem(state)?.key ? 1 : 0);
      return {
        ok: true,
        changed: true,
        record: {
          state: nextState,
          revision,
          queueRevision: record.queueRevision + 1,
        },
        effects: advanceEffectIfNewCurrent(state, nextState, revision, now),
      };
    }

    case "mediaFailed": {
      if (!state.queue.some((item) => item.roomMedia === event.roomMediaId)) {
        return { ok: true, changed: false, record, effects: [] };
      }
      const nextState = replaceQueueMatching(
        state,
        event.roomMediaId,
        (item) =>
          event.fallbackReadyTemplate
            ? {
                ...event.fallbackReadyTemplate,
                key: item.key,
                addedBy: item.addedBy,
                createdAt: item.createdAt,
              }
            : {
                key: item.key,
                roomMedia: item.roomMedia,
                addedBy: item.addedBy,
                createdAt: item.createdAt,
                kind: "failed",
                title: item.title,
                message: event.message,
              },
        now,
      );
      const revision =
        record.revision + (currentItem(nextState)?.key !== currentItem(state)?.key ? 1 : 0);
      return {
        ok: true,
        changed: true,
        record: {
          state: nextState,
          revision,
          queueRevision: record.queueRevision + 1,
        },
        effects: advanceEffectIfNewCurrent(state, nextState, revision, now),
      };
    }

    case "requeueFailedMedia": {
      if (
        !state.queue.some(
          (item) => item.roomMedia === event.roomMediaId && item.kind === "failed",
        )
      ) {
        return { ok: true, changed: false, record, effects: [] };
      }
      const resetNonReady = (item: NonReadyItem): NonReadyItem =>
        item.roomMedia === event.roomMediaId && item.kind === "failed"
          ? {
              key: item.key,
              roomMedia: item.roomMedia,
              addedBy: item.addedBy,
              createdAt: item.createdAt,
              kind: "processing",
              title: item.title,
            }
          : item;
      const resetQueueItem = (item: QueueItem): QueueItem =>
        item.roomMedia === event.roomMediaId && item.kind === "failed"
          ? {
              key: item.key,
              roomMedia: item.roomMedia,
              addedBy: item.addedBy,
              createdAt: item.createdAt,
              kind: "processing",
              title: item.title,
            }
          : item;
      let nextState: PlaybackState;
      switch (state.kind) {
        case "occupiedWaiting":
          nextState = { ...state, queue: state.queue.map(resetNonReady) };
          break;
        case "empty":
          nextState = { ...state, queue: state.queue.map(resetQueueItem) };
          break;
        case "occupiedPlaying":
          nextState = { ...state, queue: state.queue.map(resetQueueItem) };
          break;
        case "occupiedPaused":
          nextState = { ...state, queue: state.queue.map(resetQueueItem) };
          break;
        default:
          return assertNever(state);
      }
      return {
        ok: true,
        changed: true,
        record: {
          state: nextState,
          revision: record.revision,
          queueRevision: record.queueRevision + 1,
        },
        effects: [],
      };
    }

    case "markOccupied": {
      if (state.kind !== "empty") {
        return {
          ok: true,
          changed: false,
          record,
          effects: [
            {
              kind: "upsertOccupancy",
              occupied: true,
              presenceCheckAt: state.presenceCheckAt,
            },
          ],
        };
      }
      const checkAt = now + PRESENCE_CHECK_INTERVAL_MS;
      const generation = state.occupancyGeneration + 1;
      const { transport, queue } = state;
      let nextState: PlaybackState;
      switch (transport.kind) {
        case "playing":
          nextState = {
            kind: "occupiedPlaying",
            occupancyGeneration: generation,
            current: transport.current,
            anchorPositionMs: transport.anchorPositionMs,
            anchorUpdatedAt: transport.anchorUpdatedAt,
            queue,
          };
          break;
        case "paused":
          nextState = {
            kind: "occupiedPaused",
            occupancyGeneration: generation,
            current: transport.current,
            anchorPositionMs: transport.anchorPositionMs,
            anchorUpdatedAt: transport.anchorUpdatedAt,
            reason: transport.reason,
            queue,
          };
          break;
        case "idle":
          nextState = promoteReadyFromOccupiedQueue(
            { occupancyGeneration: generation },
            queue,
            now,
          );
          break;
        default:
          return assertNever(transport);
      }

      const promoted = currentItem(nextState)?.key !== currentItem(state)?.key;
      const revision = record.revision + (promoted ? 1 : 0);
      const queueRevision = record.queueRevision + (promoted ? 1 : 0);

      return {
        ok: true,
        changed: true,
        record: { state: nextState, revision, queueRevision },
        effects: [
          { kind: "upsertOccupancy", occupied: true, presenceCheckAt: checkAt },
          { kind: "schedulePresenceCheck", delayMs: PRESENCE_CHECK_INTERVAL_MS, checkAt },
          ...advanceEffectIfNewCurrent(state, nextState, revision, now),
        ],
      };
    }

    case "markEmpty": {
      if (state.kind === "empty") {
        return { ok: true, changed: false, record, effects: [] };
      }
      const generation = state.occupancyGeneration + 1;
      const transport =
        state.kind === "occupiedPlaying"
          ? {
              kind: "playing" as const,
              current: state.current,
              anchorPositionMs: state.anchorPositionMs,
              anchorUpdatedAt: state.anchorUpdatedAt,
            }
          : state.kind === "occupiedPaused"
            ? {
                kind: "paused" as const,
                current: state.current,
                anchorPositionMs: state.anchorPositionMs,
                anchorUpdatedAt: state.anchorUpdatedAt,
                reason: state.reason,
              }
            : { kind: "idle" as const };

      const nextState: PlaybackState = {
        kind: "empty",
        emptySince: now,
        occupancyGeneration: generation,
        transport,
        queue: [...state.queue],
      };
      return {
        ok: true,
        changed: true,
        record: {
          state: nextState,
          revision: record.revision,
          queueRevision: record.queueRevision,
        },
        effects: [
          { kind: "upsertOccupancy", occupied: false, presenceCheckAt: undefined },
          {
            kind: "schedulePauseIfEmpty",
            delayMs: EMPTY_PAUSE_GRACE_MS,
            occupancyGeneration: generation,
          },
          {
            kind: "scheduleDeleteIfEmpty",
            delayMs: EMPTY_ROOM_LIFETIME_MS,
            occupancyGeneration: generation,
          },
        ],
      };
    }

    case "pauseIfEmpty": {
      if (
        state.kind !== "empty" ||
        state.occupancyGeneration !== event.occupancyGeneration ||
        state.transport.kind !== "playing"
      ) {
        return { ok: true, changed: false, record, effects: [] };
      }
      const nextState: PlaybackState = {
        ...state,
        transport: {
          kind: "paused",
          current: state.transport.current,
          anchorPositionMs: projectedPositionMs(state, now),
          anchorUpdatedAt: now,
          reason: "room_empty",
        },
      };
      return {
        ok: true,
        changed: true,
        record: {
          state: nextState,
          revision: record.revision + 1,
          queueRevision: record.queueRevision,
        },
        effects: [],
      };
    }

    default:
      return assertNever(event);
  }
}

export function assertPlaybackInvariants(record: PlaybackRecord): void {
  if (!Number.isInteger(record.revision) || record.revision < 0) {
    throw new Error(`Invalid revision: ${record.revision}`);
  }
  if (!Number.isInteger(record.queueRevision) || record.queueRevision < 0) {
    throw new Error(`Invalid queueRevision: ${record.queueRevision}`);
  }

  const { state } = record;
  if (!Number.isInteger(state.occupancyGeneration) || state.occupancyGeneration < 0) {
    throw new Error(`Invalid occupancyGeneration: ${state.occupancyGeneration}`);
  }
  if (state.queue.length > MAX_QUEUE_ITEMS) {
    throw new Error(`Queue exceeds MAX_QUEUE_ITEMS (${state.queue.length})`);
  }

  if (state.kind === "occupiedWaiting") {
    for (const item of state.queue as readonly QueueItem[]) {
      if (item.kind === "ready") {
        throw new Error(`occupiedWaiting contains unpromoted ready item ${item.key}`);
      }
    }
  }

  const keys = new Set<string>();
  const current = currentItem(state);
  if (current) {
    keys.add(current.key);
    if (
      current.transposeSemitones !== undefined &&
      (!Number.isInteger(current.transposeSemitones) ||
        current.transposeSemitones < -6 ||
        current.transposeSemitones > 6)
    ) {
      throw new Error(`Invalid current transposeSemitones: ${current.transposeSemitones}`);
    }
  }
  for (const item of state.queue) {
    if (keys.has(item.key)) {
      throw new Error(`Duplicate queue key: ${item.key}`);
    }
    keys.add(item.key);
  }

  const timing = activeTiming(state);
  if (timing) {
    if (!Number.isFinite(timing.anchorPositionMs) || timing.anchorPositionMs < 0) {
      throw new Error(`Invalid anchorPositionMs: ${timing.anchorPositionMs}`);
    }
    if (!Number.isFinite(timing.anchorUpdatedAt)) {
      throw new Error(`Invalid anchorUpdatedAt: ${timing.anchorUpdatedAt}`);
    }
  }
}
