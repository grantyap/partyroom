import { v, type Infer } from "convex/values";

export const EMPTY_ROOM_LIFETIME_MS = 24 * 60 * 60_000;

export const roomMemberPermissionsSchema = v.object({
  controlPlayback: v.boolean(),
  addToQueue: v.boolean(),
  reorderQueue: v.boolean(),
  removeFromQueue: v.boolean(),
  sendChat: v.boolean(),
  useMicrophone: v.optional(v.boolean()),
});

type RoomMemberPermissions = Infer<typeof roomMemberPermissionsSchema>;

export const defaultRoomMemberPermissions = {
  controlPlayback: false,
  addToQueue: true,
  reorderQueue: false,
  removeFromQueue: false,
  sendChat: true,
  useMicrophone: true,
} satisfies RoomMemberPermissions;
