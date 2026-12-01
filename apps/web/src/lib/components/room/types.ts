import { api } from "@partyroom/backend/convex/_generated/api.js";
import type { FunctionReturnType } from "convex/server";

export type ChatMessage = FunctionReturnType<(typeof api.chat)["getMessages"]>[number];

export type Playback = NonNullable<FunctionReturnType<(typeof api.playback)["get"]>>;

export type Room = Extract<
  FunctionReturnType<(typeof api.rooms)["getRoomByName"]>,
  { status: "ok" }
>["room"];

export type RoomMemberPermissions = Room["memberPermissions"];

export type RoomMemberPermission = keyof RoomMemberPermissions;

export type RoomMediaItem = FunctionReturnType<(typeof api.media.jobs)["listRoomMedia"]>[number];

export type CurrentMedia = {
  _id: RoomMediaItem["_id"];
  title?: string | null;
  duration?: number;
  finalUrl?: string | null;
  instrumentalUrl?: string | null;
  lyrics: RoomMediaItem["lyrics"];
  enrichmentState?: RoomMediaItem["enrichmentState"];
  selectedLyricsId?: string;
  lyricsOffsetMs: number;
};

export type MediaStep = RoomMediaItem["steps"][number];

export type OverlayMessage = {
  id: string;
  body: string;
  color: string;
};
