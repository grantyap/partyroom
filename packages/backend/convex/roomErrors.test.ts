import { ConvexError } from "convex/values";
import { describe, expect, test } from "vitest";
import {
  formatRoomError,
  isRoomError,
  parseRoomError,
  roomError,
  roomErrorCodes,
} from "./roomErrors";

describe("roomErrors", () => {
  test("creates ConvexError instances with typed code and message payload", () => {
    const err = roomError(roomErrorCodes.ROOM_NOT_FOUND, "Room not found");
    expect(err).toBeInstanceOf(ConvexError);
    expect(err.data).toEqual({
      code: roomErrorCodes.ROOM_NOT_FOUND,
      message: "Room not found",
    });
    expect(parseRoomError(err)).toEqual({
      code: roomErrorCodes.ROOM_NOT_FOUND,
      message: "Room not found",
    });
    expect(isRoomError(err, roomErrorCodes.ROOM_NOT_FOUND)).toBe(true);
    expect(isRoomError(err, roomErrorCodes.UNAUTHORIZED)).toBe(false);
    expect(formatRoomError(err, "Fallback")).toBe("Room not found");
  });

  test("parses serialized client errors with data payload", () => {
    const serialized = {
      name: "ConvexError",
      message: "Uncaught ConvexError: ...",
      data: { code: roomErrorCodes.QUEUE_FULL, message: "The queue is full" },
    };
    expect(parseRoomError(serialized)).toEqual({
      code: roomErrorCodes.QUEUE_FULL,
      message: "The queue is full",
    });
    expect(formatRoomError(serialized, "Fallback")).toBe("The queue is full");
  });

  test("falls back to legacy plain Error messages for rolling-deploy compatibility", () => {
    const legacy = new Error("Server Error: Premium subscription required");
    expect(isRoomError(legacy, roomErrorCodes.PREMIUM_REQUIRED)).toBe(true);
    expect(formatRoomError(legacy, "Fallback")).toBe("Premium subscription required");

    const notFound = new Error("Uncaught Error: Room not found");
    expect(isRoomError(notFound, roomErrorCodes.ROOM_NOT_FOUND)).toBe(true);
  });

  test("returns fallback for unknown non-Error values", () => {
    expect(parseRoomError(null)).toBeNull();
    expect(parseRoomError({ data: { code: "UNKNOWN", message: "nope" } })).toBeNull();
    expect(formatRoomError(undefined, "Something went wrong")).toBe("Something went wrong");
  });
});
