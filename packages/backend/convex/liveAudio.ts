import { v } from "convex/values";
import { AccessToken, TrackSource } from "livekit-server-sdk";
import { internal } from "./_generated/api";
import { action, env, internalQuery } from "./_generated/server";
import { capabilities } from "./capabilities";
import { requireRoomAction, userHasRoomPermission } from "./rooms";
import { defaultRoomMemberPermissions } from "./rooms.schema";

export const access = internalQuery({
  args: { roomId: v.id("rooms") },
  returns: v.object({
    userId: v.string(),
    name: v.string(),
    open: v.boolean(),
    canPublish: v.boolean(),
  }),
  handler: async (ctx, { roomId }) => {
    const { room, user } = await requireRoomAction(ctx, roomId, capabilities.rooms.read);
    return {
      userId: user._id,
      name: user.name || "Guest",
      open: room.memberPermissions.useMicrophone ?? defaultRoomMemberPermissions.useMicrophone,
      canPublish: userHasRoomPermission({
        room,
        user: user._id,
        permission: capabilities.rooms.useMicrophone,
      }),
    };
  },
});

export const join = action({
  args: { roomId: v.id("rooms") },
  returns: v.union(
    v.null(),
    v.object({
      url: v.string(),
      token: v.string(),
      canPublish: v.boolean(),
      open: v.boolean(),
    }),
  ),
  handler: async (
    ctx,
    { roomId },
  ): Promise<{
    url: string;
    token: string;
    canPublish: boolean;
    open: boolean;
  } | null> => {
    const { LIVEKIT_URL: url, LIVEKIT_API_KEY: key, LIVEKIT_API_SECRET: secret } = env;
    if (!url || !key || !secret) return null;
    const { userId, name, canPublish, open } = await ctx.runQuery(internal.liveAudio.access, {
      roomId,
    });
    // Give each tab its own identity so a second device doesn't evict the first.
    const token = new AccessToken(key, secret, {
      identity: `${userId}:${crypto.randomUUID()}`,
      name,
      ttl: 120,
    });
    // Changing visitor access moves everyone to a distinct media room. An open-mic
    // credential can never publish to the host-only session, even before expiry.
    token.addGrant({
      roomJoin: true,
      room: `partyroom-${roomId}-${open ? "open" : "host"}`,
      canSubscribe: true,
      canPublish,
      ...(canPublish && { canPublishSources: [TrackSource.MICROPHONE] }),
      canPublishData: false,
      canUpdateOwnMetadata: false,
    });
    return { url, token: await token.toJwt(), canPublish, open };
  },
});
