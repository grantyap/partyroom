import { type ArtifactId } from "@partyroom/activities";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import {
  action,
  internalMutation,
  mutation,
  query,
  type MutationCtx,
  type QueryCtx,
} from "./_generated/server";
import { activities } from "./activities/workflowManager";
import { authComponent } from "./auth";
import { capabilities, type RoomPermission } from "./capabilities";
import { removeRoomMedia } from "./media/domain/jobs";
import {
  activeTiming,
  currentItem,
  isPlaying,
  PRESENCE_CHECK_INTERVAL_MS,
  queueItems,
  transitionPlayback,
  type PlaybackEffect,
  type PlaybackEvent,
  type QueueItem,
  type ReadyItem,
  type ReadyItemTemplate,
  type TimingUpdate,
} from "./playbackState";
import { presence } from "./presenceComponent";
import { roomError, roomErrorCodes } from "./roomErrors";
import { requireRoomAction, userHasRoomPermission } from "./rooms";

export { moveQueueItem } from "./playbackState";
export type TimingStateVectorUpdate = TimingUpdate;

const queueItemResultBase = {
  _id: v.string(),
  roomMedia: v.id("roomMedia"),
  addedBy: v.object({
    _id: v.string(),
    name: v.string(),
    image: v.union(v.string(), v.null()),
  }),
  createdAt: v.number(),
};
const processingQueueItemResult = v.object({
  ...queueItemResultBase,
  kind: v.literal("processing"),
  availability: v.literal("processing"),
  title: v.optional(v.string()),
});
const failedQueueItemResult = v.object({
  ...queueItemResultBase,
  kind: v.literal("failed"),
  availability: v.literal("failed"),
  title: v.optional(v.string()),
  message: v.string(),
});
const readyQueueItemFields = {
  ...queueItemResultBase,
  kind: v.literal("ready"),
  availability: v.literal("ready"),
  asset: v.id("mediaAssets"),
  title: v.string(),
  durationSeconds: v.union(v.number(), v.null()),
  transposeSemitones: v.number(),
};
const readyQueueItemResult = v.object(readyQueueItemFields);
const currentQueueItemResult = v.object({
  ...readyQueueItemFields,
  finalUrl: v.union(v.string(), v.null()),
  instrumentalUrl: v.union(v.string(), v.null()),
});
const playbackResult = v.object({
  playback: v.object({
    vector: v.object({
      position: v.number(),
      velocity: v.number(),
      acceleration: v.number(),
      timestamp: v.number(),
    }),
    revision: v.number(),
    queueRevision: v.number(),
    stateKind: v.union(
      v.literal("empty"),
      v.literal("occupiedWaiting"),
      v.literal("occupiedPlaying"),
      v.literal("occupiedPaused"),
    ),
  }),
  current: v.union(currentQueueItemResult, v.null()),
  queue: v.array(v.union(processingQueueItemResult, failedQueueItemResult, readyQueueItemResult)),
  permissions: v.object({
    controlPlayback: v.boolean(),
    addToQueue: v.boolean(),
    reorderQueue: v.boolean(),
    removeFromQueue: v.boolean(),
    sendChat: v.boolean(),
    updateRoom: v.boolean(),
  }),
});

type AddedBy = { _id: string; name: string; image: string | null };

async function optionalPlaybackForRoom(ctx: QueryCtx | MutationCtx, roomId: Id<"rooms">) {
  return await ctx.db
    .query("roomPlayback")
    .withIndex("by_room", (q) => q.eq("room", roomId))
    .unique();
}

async function playbackForRoom(ctx: QueryCtx | MutationCtx, roomId: Id<"rooms">) {
  const playback = await optionalPlaybackForRoom(ctx, roomId);
  if (!playback) {
    throw roomError(roomErrorCodes.ROOM_PLAYBACK_NOT_FOUND, "Room playback state not found");
  }
  return playback;
}

async function upsertRoomOccupancy(
  ctx: MutationCtx,
  roomId: Id<"rooms">,
  patch: { occupied: boolean; presenceCheckAt?: number },
) {
  const existing = await ctx.db
    .query("roomOccupancy")
    .withIndex("by_room", (q) => q.eq("room", roomId))
    .unique();
  if (existing) {
    await ctx.db.patch("roomOccupancy", existing._id, patch);
  } else {
    await ctx.db.insert("roomOccupancy", { room: roomId, ...patch });
  }
}

async function applyPlaybackEffects(
  ctx: MutationCtx,
  roomId: Id<"rooms">,
  effects: readonly PlaybackEffect[],
) {
  for (const effect of effects) {
    switch (effect.kind) {
      case "scheduleAdvance":
        await ctx.scheduler.runAfter(effect.delayMs, internal.playback.finishIfCurrent, {
          roomId,
          currentKey: effect.currentKey,
          expectedRevision: effect.expectedRevision,
        });
        break;
      case "upsertOccupancy":
        await upsertRoomOccupancy(ctx, roomId, {
          occupied: effect.occupied,
          presenceCheckAt: effect.presenceCheckAt,
        });
        break;
      case "schedulePresenceCheck":
        await ctx.scheduler.runAfter(effect.delayMs, internal.playback.checkPresence, {
          roomId,
          checkAt: effect.checkAt,
        });
        break;
      case "schedulePauseIfEmpty":
        await ctx.scheduler.runAfter(effect.delayMs, internal.playback.pauseIfEmpty, {
          roomId,
          occupancyGeneration: effect.occupancyGeneration,
        });
        break;
      case "scheduleDeleteIfEmpty":
        await ctx.scheduler.runAfter(effect.delayMs, internal.playback.deleteIfEmpty, {
          roomId,
          occupancyGeneration: effect.occupancyGeneration,
        });
        break;
    }
  }
}

async function applyPlaybackTransition(
  ctx: MutationCtx,
  playback: Doc<"roomPlayback">,
  event: PlaybackEvent,
  now = Date.now(),
) {
  const result = transitionPlayback(
    {
      state: playback.state,
      revision: playback.revision,
      queueRevision: playback.queueRevision,
    },
    event,
    now,
  );
  if (!result.ok) {
    throw roomError(result.error.code, result.error.message);
  }
  if (result.changed) {
    await ctx.db.patch("roomPlayback", playback._id, result.record);
  }
  await applyPlaybackEffects(ctx, playback.room, result.effects);
  return result;
}

async function readyTemplateForRoomMedia(
  ctx: QueryCtx | MutationCtx,
  roomMediaId: Id<"roomMedia">,
): Promise<ReadyItemTemplate | null> {
  const roomMedia = await ctx.db.get("roomMedia", roomMediaId);
  if (!roomMedia) return null;
  const job = await ctx.db.get("mediaJobs", roomMedia.job);
  if (!roomMedia.asset && job?.state !== "ready") return null;
  const assetId = roomMedia.asset ?? job?.asset;
  const asset = assetId ? await ctx.db.get("mediaAssets", assetId) : null;
  if (!asset || asset.state !== "ready" || !asset.finalArtifactId) return null;
  return {
    roomMedia: roomMedia._id,
    kind: "ready",
    asset: asset._id,
    title: asset.title?.trim() || "Untitled media",
    durationSeconds: asset.duration ?? null,
    finalArtifactId: asset.finalArtifactId,
  };
}

async function initialQueueItem(
  ctx: MutationCtx,
  roomMedia: Doc<"roomMedia">,
  addedBy: string,
  searchTitle?: string,
): Promise<QueueItem> {
  const base = {
    key: crypto.randomUUID(),
    roomMedia: roomMedia._id,
    addedBy,
    createdAt: Date.now(),
  };
  const ready = await readyTemplateForRoomMedia(ctx, roomMedia._id);
  if (ready) return { ...base, ...ready };
  const job = await ctx.db.get("mediaJobs", roomMedia.job);
  return job?.state === "failed"
    ? { ...base, kind: "failed", message: job.errorMessage ?? "Media processing failed" }
    : { ...base, kind: "processing", title: searchTitle };
}

function userCan(room: Doc<"rooms">, userId: string, permission: RoomPermission) {
  return userHasRoomPermission({ user: userId, room, permission });
}

async function artifactUrl(ctx: QueryCtx, artifactId: string) {
  return await activities.getArtifactUrl(ctx, artifactId as ArtifactId);
}

async function addedByUsersForClient(ctx: QueryCtx, items: readonly QueueItem[]) {
  const userIds = [...new Set(items.map((item) => item.addedBy))];
  return new Map(
    await Promise.all(
      userIds.map(async (userId) => {
        const user = await authComponent.getAnyUserById(ctx, userId);
        const addedBy: AddedBy = {
          _id: userId,
          name: user?.name?.trim() || user?.username?.trim() || "Guest",
          image: user?.image ?? null,
        };
        return [userId, addedBy] as const;
      }),
    ),
  );
}

function readyQueueItemForClient(item: ReadyItem, addedBy: AddedBy) {
  return {
    _id: item.key,
    roomMedia: item.roomMedia,
    addedBy,
    createdAt: item.createdAt,
    kind: item.kind,
    availability: item.kind,
    asset: item.asset,
    title: item.title,
    durationSeconds: item.durationSeconds,
    transposeSemitones: item.transposeSemitones ?? 0,
  };
}

async function currentQueueItemForClient(ctx: QueryCtx, item: ReadyItem, addedBy: AddedBy) {
  const [asset, finalUrl] = await Promise.all([
    ctx.db.get("mediaAssets", item.asset),
    artifactUrl(ctx, item.finalArtifactId),
  ]);
  const instrumentalUrl = asset?.instrumentalArtifactId
    ? await artifactUrl(ctx, asset.instrumentalArtifactId)
    : null;
  return {
    ...readyQueueItemForClient(item, addedBy),
    finalUrl,
    instrumentalUrl,
  };
}

function queueItemForClient(item: QueueItem, addedBy: AddedBy) {
  const base = {
    _id: item.key,
    roomMedia: item.roomMedia,
    addedBy,
    createdAt: item.createdAt,
    title: item.title,
  };
  if (item.kind === "processing") {
    return { ...base, kind: item.kind, availability: item.kind };
  }
  if (item.kind === "failed") {
    return {
      ...base,
      kind: item.kind,
      availability: item.kind,
      message: item.message,
    };
  }
  return readyQueueItemForClient(item, addedBy);
}

export const get = query({
  args: { roomId: v.id("rooms") },
  returns: playbackResult,
  handler: async (ctx, { roomId }) => {
    const { room, user } = await requireRoomAction(ctx, roomId, capabilities.rooms.read);
    const playback = await playbackForRoom(ctx, roomId);
    const current = currentItem(playback.state);
    const timing = activeTiming(playback.state);
    const items = [...queueItems(playback.state), ...(current ? [current] : [])];
    const addedByUsers = await addedByUsersForClient(ctx, items);
    const queue = queueItems(playback.state).map((item) =>
      queueItemForClient(item, addedByUsers.get(item.addedBy)!),
    );
    return {
      playback: {
        vector: {
          position: (timing?.anchorPositionMs ?? 0) / 1_000,
          velocity: isPlaying(playback.state) ? 1 : 0,
          acceleration: 0,
          timestamp: (timing?.anchorUpdatedAt ?? Date.now()) / 1_000,
        },
        revision: playback.revision,
        queueRevision: playback.queueRevision,
        stateKind: playback.state.kind,
      },
      current: current
        ? await currentQueueItemForClient(ctx, current, addedByUsers.get(current.addedBy)!)
        : null,
      queue,
      permissions: {
        controlPlayback: userCan(room, user._id, capabilities.rooms.controlPlayback),
        addToQueue: userCan(room, user._id, capabilities.rooms.addToQueue),
        reorderQueue: userCan(room, user._id, capabilities.rooms.reorderQueue),
        removeFromQueue: userCan(room, user._id, capabilities.rooms.removeFromQueue),
        sendChat: userCan(room, user._id, capabilities.rooms.chat),
        updateRoom: userCan(room, user._id, capabilities.rooms.update),
      },
    };
  },
});

export const clock = action({
  args: {},
  returns: v.object({ timestamp: v.number() }),
  handler: async () => ({ timestamp: Date.now() / 1_000 }),
});

export async function enqueueRoomMedia(
  ctx: MutationCtx,
  args: { roomId: Id<"rooms">; roomMediaId: Id<"roomMedia">; addedBy: string; searchTitle?: string },
) {
  const roomMedia = await ctx.db.get("roomMedia", args.roomMediaId);
  if (!roomMedia || roomMedia.room !== args.roomId) {
    throw roomError(roomErrorCodes.ROOM_MEDIA_NOT_FOUND, "Room media item not found");
  }
  const playback = await playbackForRoom(ctx, args.roomId);
  const item = await initialQueueItem(ctx, roomMedia, args.addedBy, args.searchTitle);
  await applyPlaybackTransition(ctx, playback, { kind: "enqueue", item });
  return item.key;
}

export const add = mutation({
  args: { roomId: v.id("rooms"), roomMediaId: v.id("roomMedia") },
  returns: v.string(),
  handler: async (ctx, args) => {
    const { user } = await requireRoomAction(ctx, args.roomId, capabilities.rooms.addToQueue);
    return await enqueueRoomMedia(ctx, { ...args, addedBy: user._id });
  },
});

export async function updateRoomTiming(
  ctx: MutationCtx,
  {
    roomId,
    currentKey,
    update,
    playStartDelayMs,
  }: {
    roomId: Id<"rooms">;
    currentKey: string;
    update: TimingUpdate;
    playStartDelayMs?: number;
  },
  now = Date.now(),
) {
  const playback = await playbackForRoom(ctx, roomId);
  await applyPlaybackTransition(
    ctx,
    playback,
    {
      kind: "updateTiming",
      currentKey,
      update,
      playStartDelayMs,
    },
    now,
  );
}

export const update = mutation({
  args: {
    roomId: v.id("rooms"),
    currentKey: v.string(),
    vector: v.object({
      position: v.optional(v.number()),
      velocity: v.optional(v.number()),
      acceleration: v.optional(v.number()),
    }),
    playStartDelaySeconds: v.optional(v.number()),
  },
  returns: v.null(),
  handler: async (ctx, { roomId, currentKey, vector, playStartDelaySeconds }) => {
    await requireRoomAction(ctx, roomId, capabilities.rooms.controlPlayback);
    await updateRoomTiming(ctx, {
      roomId,
      currentKey,
      update: vector,
      playStartDelayMs:
        playStartDelaySeconds === undefined ? undefined : playStartDelaySeconds * 1_000,
    });
    return null;
  },
});

export async function transposeRoomPlayback(
  ctx: MutationCtx,
  { roomId, currentKey, semitones }: { roomId: Id<"rooms">; currentKey: string; semitones: number },
) {
  const playback = await playbackForRoom(ctx, roomId);
  await applyPlaybackTransition(ctx, playback, { kind: "transpose", currentKey, semitones });
}

export const transpose = mutation({
  args: { roomId: v.id("rooms"), currentKey: v.string(), semitones: v.number() },
  returns: v.null(),
  handler: async (ctx, args) => {
    await requireRoomAction(ctx, args.roomId, capabilities.rooms.controlPlayback);
    await transposeRoomPlayback(ctx, args);
    return null;
  },
});

export async function advanceRoomPlayback(
  ctx: MutationCtx,
  args: {
    roomId: Id<"rooms">;
    currentKey: string;
    expectedRevision?: number;
    requirePlaying?: boolean;
  },
) {
  const playback = await playbackForRoom(ctx, args.roomId);
  await applyPlaybackTransition(ctx, playback, {
    kind: "advance",
    currentKey: args.currentKey,
    expectedRevision: args.expectedRevision,
    requirePlaying: args.requirePlaying,
  });
}

export const advance = mutation({
  args: { roomId: v.id("rooms"), currentKey: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    await requireRoomAction(ctx, args.roomId, capabilities.rooms.controlPlayback);
    await advanceRoomPlayback(ctx, args);
    return null;
  },
});

export const finishIfCurrent = internalMutation({
  args: { roomId: v.id("rooms"), currentKey: v.string(), expectedRevision: v.number() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const playback = await optionalPlaybackForRoom(ctx, args.roomId);
    if (!playback) return null;
    await applyPlaybackTransition(ctx, playback, {
      kind: "advance",
      currentKey: args.currentKey,
      expectedRevision: args.expectedRevision,
      requirePlaying: true,
    });
    return null;
  },
});

export const remove = mutation({
  args: { roomId: v.id("rooms"), queueItemKey: v.string() },
  returns: v.null(),
  handler: async (ctx, { roomId, queueItemKey }) => {
    await requireRoomAction(ctx, roomId, capabilities.rooms.removeFromQueue);
    const playback = await playbackForRoom(ctx, roomId);
    await applyPlaybackTransition(ctx, playback, { kind: "remove", queueItemKey });
    return null;
  },
});

export const reorder = mutation({
  args: {
    roomId: v.id("rooms"),
    queueItemKey: v.string(),
    beforeItemKey: v.union(v.string(), v.null()),
    afterItemKey: v.optional(v.union(v.string(), v.null())),
  },
  returns: v.null(),
  handler: async (ctx, { roomId, queueItemKey, beforeItemKey }) => {
    await requireRoomAction(ctx, roomId, capabilities.rooms.reorderQueue);
    const playback = await playbackForRoom(ctx, roomId);
    await applyPlaybackTransition(ctx, playback, {
      kind: "reorder",
      queueItemKey,
      beforeItemKey,
    });
    return null;
  },
});

export const setLyrics = mutation({
  args: {
    roomId: v.id("rooms"),
    lyricsId: v.union(v.string(), v.null()),
    offsetMs: v.number(),
  },
  returns: v.null(),
  handler: async (ctx, { roomId, lyricsId, offsetMs }) => {
    await requireRoomAction(ctx, roomId, capabilities.rooms.controlPlayback);
    const playback = await playbackForRoom(ctx, roomId);
    const current = currentItem(playback.state);
    if (!current) throw roomError(roomErrorCodes.NOTHING_PLAYING, "Nothing is playing");
    const roomMedia = await ctx.db.get("roomMedia", current.roomMedia);
    if (!roomMedia || roomMedia.room !== roomId) {
      throw roomError(roomErrorCodes.ROOM_MEDIA_NOT_FOUND, "Room media item not found");
    }
    if (lyricsId !== null) {
      const tracks = await ctx.db
        .query("mediaLyricTracks")
        .withIndex("by_asset", (q) => q.eq("asset", current.asset))
        .take(20);
      if (!tracks.some((track) => track.source === lyricsId && track.state === "ready")) {
        throw roomError(roomErrorCodes.LYRICS_TRACK_NOT_FOUND, "Lyrics track not found");
      }
    }
    await ctx.db.patch("roomMedia", roomMedia._id, {
      selectedLyricsId: lyricsId ?? undefined,
      lyricsOffsetMs: Math.max(-30_000, Math.min(30_000, offsetMs)),
    });
    return null;
  },
});

async function schedulePresenceCheck(ctx: MutationCtx, playback: Doc<"roomPlayback">) {
  const checkAt = Date.now() + PRESENCE_CHECK_INTERVAL_MS;
  if (playback.state.kind === "empty") return;
  // Store presenceCheckAt in roomOccupancy rather than patching roomPlayback so
  // 30-second occupancy ticks do not invalidate playback.get and listRoomMedia.
  await upsertRoomOccupancy(ctx, playback.room, {
    occupied: true,
    presenceCheckAt: checkAt,
  });
  await ctx.scheduler.runAfter(PRESENCE_CHECK_INTERVAL_MS, internal.playback.checkPresence, {
    roomId: playback.room,
    checkAt,
  });
}

export async function markRoomOccupied(ctx: MutationCtx, roomId: Id<"rooms">) {
  const occupancy = await ctx.db
    .query("roomOccupancy")
    .withIndex("by_room", (q) => q.eq("room", roomId))
    .unique();
  if (occupancy?.occupied) return;

  const playback = await optionalPlaybackForRoom(ctx, roomId);
  if (!playback) return;
  await applyPlaybackTransition(ctx, playback, { kind: "markOccupied" });
}

async function markRoomEmpty(ctx: MutationCtx, playback: Doc<"roomPlayback">) {
  await applyPlaybackTransition(ctx, playback, { kind: "markEmpty" });
}

export async function observeRoomPresence(ctx: MutationCtx, roomId: Id<"rooms">) {
  const playback = await optionalPlaybackForRoom(ctx, roomId);
  if (!playback) return;
  const online = await presence.listRoom(ctx, roomId, true, 1);
  if (online.length > 0) await markRoomOccupied(ctx, roomId);
  else await markRoomEmpty(ctx, playback);
}

export const recordOccupied = internalMutation({
  args: { roomId: v.id("rooms") },
  returns: v.null(),
  handler: async (ctx, { roomId }) => {
    if (await ctx.db.get("rooms", roomId)) await markRoomOccupied(ctx, roomId);
    return null;
  },
});

export const observePresence = internalMutation({
  args: { roomId: v.id("rooms") },
  returns: v.null(),
  handler: async (ctx, { roomId }) => {
    if (await ctx.db.get("rooms", roomId)) await observeRoomPresence(ctx, roomId);
    return null;
  },
});

export const checkPresence = internalMutation({
  args: { roomId: v.id("rooms"), checkAt: v.number() },
  returns: v.null(),
  handler: async (ctx, { roomId, checkAt }) => {
    const [playback, occupancy] = await Promise.all([
      optionalPlaybackForRoom(ctx, roomId),
      ctx.db
        .query("roomOccupancy")
        .withIndex("by_room", (q) => q.eq("room", roomId))
        .unique(),
    ]);
    if (!playback) return null;
    const expectedCheckAt =
      occupancy?.presenceCheckAt ??
      (playback.state.kind === "empty" ? undefined : playback.state.presenceCheckAt);
    if (playback.state.kind === "empty" || expectedCheckAt !== checkAt) return null;
    const online = await presence.listRoom(ctx, roomId, true, 1);
    if (online.length === 0) await markRoomEmpty(ctx, playback);
    else await schedulePresenceCheck(ctx, playback);
    return null;
  },
});

export const pauseIfEmpty = internalMutation({
  args: { roomId: v.id("rooms"), occupancyGeneration: v.number() },
  returns: v.null(),
  handler: async (ctx, { roomId, occupancyGeneration }) => {
    const playback = await optionalPlaybackForRoom(ctx, roomId);
    if (!playback) return null;
    await applyPlaybackTransition(ctx, playback, { kind: "pauseIfEmpty", occupancyGeneration });
    return null;
  },
});

export const deleteIfEmpty = internalMutation({
  args: { roomId: v.id("rooms"), occupancyGeneration: v.number() },
  returns: v.null(),
  handler: async (ctx, { roomId, occupancyGeneration }) => {
    const playback = await optionalPlaybackForRoom(ctx, roomId);
    if (
      !playback ||
      playback.state.kind !== "empty" ||
      playback.state.occupancyGeneration !== occupancyGeneration
    )
      return null;
    const online = await presence.listRoom(ctx, roomId, true, 1);
    if (online.length > 0) {
      await markRoomOccupied(ctx, roomId);
      return null;
    }
    const [messages, visits, media] = await Promise.all([
      ctx.db
        .query("messages")
        .withIndex("by_room", (q) => q.eq("room", roomId))
        .take(101),
      ctx.db
        .query("roomVisits")
        .withIndex("by_room", (q) => q.eq("room", roomId))
        .take(101),
      ctx.db
        .query("roomMedia")
        .withIndex("by_room", (q) => q.eq("room", roomId))
        .take(11),
    ]);
    await Promise.all([
      ...messages.slice(0, 100).map((row) => ctx.db.delete("messages", row._id)),
      ...visits.slice(0, 100).map((row) => ctx.db.delete("roomVisits", row._id)),
    ]);
    for (const association of media.slice(0, 10))
      await removeRoomMedia(ctx, { roomId, roomMediaId: association._id });
    if (messages.length > 100 || visits.length > 100 || media.length > 10) {
      await ctx.scheduler.runAfter(0, internal.playback.deleteIfEmpty, {
        roomId,
        occupancyGeneration,
      });
      return null;
    }
    const occupancy = await ctx.db
      .query("roomOccupancy")
      .withIndex("by_room", (q) => q.eq("room", roomId))
      .unique();
    if (occupancy) await ctx.db.delete("roomOccupancy", occupancy._id);
    await ctx.db.delete("roomPlayback", playback._id);
    await ctx.db.delete("rooms", roomId);
    await presence.removeRoom(ctx, roomId);
    return null;
  },
});

export const onRoomMediaReady = internalMutation({
  args: {
    roomMediaId: v.id("roomMedia"),
    jobId: v.id("mediaJobs"),
    assetId: v.id("mediaAssets"),
  },
  returns: v.null(),
  handler: async (ctx, { roomMediaId, assetId }) => {
    const roomMedia = await ctx.db.get("roomMedia", roomMediaId);
    if (!roomMedia || roomMedia.asset !== assetId) return null;
    const playback = await optionalPlaybackForRoom(ctx, roomMedia.room);
    if (!playback) return null;
    if (!queueItems(playback.state).some((item) => item.roomMedia === roomMediaId)) return null;
    const readyTemplate = await readyTemplateForRoomMedia(ctx, roomMediaId);
    if (!readyTemplate) return null;
    await applyPlaybackTransition(ctx, playback, {
      kind: "mediaReady",
      roomMediaId,
      readyTemplate,
    });
    return null;
  },
});

export const onRoomMediaFailed = internalMutation({
  args: {
    roomMediaId: v.id("roomMedia"),
    jobId: v.id("mediaJobs"),
    message: v.string(),
  },
  returns: v.null(),
  handler: async (ctx, { roomMediaId, jobId, message }) => {
    const roomMedia = await ctx.db.get("roomMedia", roomMediaId);
    if (!roomMedia || roomMedia.job !== jobId) return null;
    const playback = await optionalPlaybackForRoom(ctx, roomMedia.room);
    if (!playback) return null;
    if (!queueItems(playback.state).some((item) => item.roomMedia === roomMediaId)) return null;
    const fallbackReadyTemplate = await readyTemplateForRoomMedia(ctx, roomMediaId);
    await applyPlaybackTransition(ctx, playback, {
      kind: "mediaFailed",
      roomMediaId,
      message,
      fallbackReadyTemplate,
    });
    return null;
  },
});
