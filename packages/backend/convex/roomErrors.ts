import { ConvexError } from "convex/values";

export const roomErrorCodes = {
  UNAUTHENTICATED: "UNAUTHENTICATED",
  UNAUTHORIZED: "UNAUTHORIZED",
  PREMIUM_REQUIRED: "PREMIUM_REQUIRED",
  ROOM_NOT_FOUND: "ROOM_NOT_FOUND",
  ROOM_PLAYBACK_NOT_FOUND: "ROOM_PLAYBACK_NOT_FOUND",
  ROOM_MEDIA_NOT_FOUND: "ROOM_MEDIA_NOT_FOUND",
  QUEUE_FULL: "QUEUE_FULL",
  QUEUE_ITEM_NOT_FOUND: "QUEUE_ITEM_NOT_FOUND",
  NOTHING_PLAYING: "NOTHING_PLAYING",
  LYRICS_TRACK_NOT_FOUND: "LYRICS_TRACK_NOT_FOUND",
  INVALID_TIMING_UPDATE: "INVALID_TIMING_UPDATE",
  INVALID_TRANSPOSITION: "INVALID_TRANSPOSITION",
  INVALID_MEDIA_URL: "INVALID_MEDIA_URL",
  INVALID_SEARCH_QUERY: "INVALID_SEARCH_QUERY",
  YOUTUBE_SEARCH_FAILED: "YOUTUBE_SEARCH_FAILED",
  INVALID_CHAT_MESSAGE: "INVALID_CHAT_MESSAGE",
  MEDIA_IN_PLAYBACK: "MEDIA_IN_PLAYBACK",
} as const;

export type RoomErrorCode = (typeof roomErrorCodes)[keyof typeof roomErrorCodes];

export type RoomErrorData = {
  code: RoomErrorCode;
  message: string;
};

const roomErrorCodeSet = new Set<string>(Object.values(roomErrorCodes));

export function isRoomErrorCode(value: unknown): value is RoomErrorCode {
  return typeof value === "string" && roomErrorCodeSet.has(value);
}

export function roomError(code: RoomErrorCode, message: string): ConvexError<RoomErrorData> {
  return new ConvexError<RoomErrorData>({ code, message });
}

function parseErrorData(data: unknown): RoomErrorData | null {
  if (typeof data !== "object" || data === null) return null;
  const candidate = data as { code?: unknown; message?: unknown };
  if (!isRoomErrorCode(candidate.code) || typeof candidate.message !== "string") {
    return null;
  }
  return { code: candidate.code, message: candidate.message };
}

/**
 * Extracts a typed room error from a ConvexError (or serialized Convex client error).
 * Also falls back to matching known legacy error messages during rolling deploys.
 */
export function parseRoomError(error: unknown): RoomErrorData | null {
  if (typeof error === "object" && error !== null && "data" in error) {
    const parsed = parseErrorData((error as { data?: unknown }).data);
    if (parsed) return parsed;
  }

  if (error instanceof Error) {
    const message = error.message;
    const lower = message.toLowerCase();
    if (message.includes("Premium subscription required")) {
      return { code: roomErrorCodes.PREMIUM_REQUIRED, message: "Premium subscription required" };
    }
    if (lower.includes("room not found")) {
      return { code: roomErrorCodes.ROOM_NOT_FOUND, message: "Room not found" };
    }
    if (message.includes("Unauthenticated")) {
      return { code: roomErrorCodes.UNAUTHENTICATED, message: "Unauthenticated" };
    }
    if (message.includes("Unauthorized")) {
      return { code: roomErrorCodes.UNAUTHORIZED, message: "Unauthorized" };
    }
    if (message.includes("The queue is full")) {
      return { code: roomErrorCodes.QUEUE_FULL, message: "The queue is full" };
    }
    if (message.includes("Queue item not found")) {
      return { code: roomErrorCodes.QUEUE_ITEM_NOT_FOUND, message: "Queue item not found" };
    }
    if (message.includes("Nothing is playing")) {
      return { code: roomErrorCodes.NOTHING_PLAYING, message: "Nothing is playing" };
    }
  }

  return null;
}

export function isRoomError(error: unknown, code: RoomErrorCode): boolean {
  return parseRoomError(error)?.code === code;
}

export function formatRoomError(error: unknown, fallback: string): string {
  const parsed = parseRoomError(error);
  if (parsed) return parsed.message;
  if (error instanceof Error && error.message.trim()) return error.message;
  return fallback;
}
