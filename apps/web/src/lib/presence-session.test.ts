import { describe, expect, test } from "bun:test";
import { PresenceSession, type PresenceHeartbeatResult } from "./presence-session";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("PresenceSession", () => {
  test("slow disconnect from previous room never clobbers the new room session", async () => {
    const disconnectCalls: Array<{ sessionToken: string; room: string }> = [];
    const disconnectDeferred = deferred<void>();
    const observedTokens: Array<string | null> = [];
    let counter = 0;

    const session = new PresenceSession({
      createSessionId: () => `sess-${++counter}`,
      onRoomTokenChange: (token) => observedTokens.push(token),
      transport: {
        heartbeat: async ({ room, session: sessionId }) => ({
          roomToken: `roomToken-${room}`,
          sessionToken: `sessionToken-${room}-${sessionId}`,
        }),
        disconnect: async (args) => {
          disconnectCalls.push(args);
          await disconnectDeferred.promise;
        },
      },
    });

    await session.start("room-1", "user-1", 10_000);
    expect(session.roomToken).toBe("roomToken-room-1");
    expect(session.sessionToken).toBe("sessionToken-room-1-sess-1");

    // Switch to room-2 while room-1 disconnect is still pending.
    await session.start("room-2", "user-1", 10_000);
    expect(session.roomToken).toBe("roomToken-room-2");
    expect(session.sessionToken).toBe("sessionToken-room-2-sess-2");

    // Now the old disconnect finishes; room-2 tokens must stay intact.
    disconnectDeferred.resolve();
    await Promise.resolve();

    expect(session.roomToken).toBe("roomToken-room-2");
    expect(session.sessionToken).toBe("sessionToken-room-2-sess-2");
    expect(session.activeRoomId).toBe("room-2");
    expect(disconnectCalls).toEqual([
      { sessionToken: "sessionToken-room-1-sess-1", room: "room-1" },
    ]);
    expect(observedTokens).toEqual(["roomToken-room-1", null, "roomToken-room-2"]);
  });

  test("stale in-flight heartbeat after stop disconnects orphaned server session and does not publish token", async () => {
    const heartbeatDeferred = deferred<PresenceHeartbeatResult>();
    const disconnectCalls: Array<{ sessionToken: string; room: string }> = [];
    const observedTokens: Array<string | null> = [];

    const session = new PresenceSession({
      createSessionId: () => "sess-1",
      onRoomTokenChange: (token) => observedTokens.push(token),
      transport: {
        heartbeat: () => heartbeatDeferred.promise,
        disconnect: async (args) => {
          disconnectCalls.push(args);
        },
      },
    });

    const startPromise = session.start("room-1", "user-1", 10_000);
    await session.stop();

    heartbeatDeferred.resolve({
      roomToken: "stale-room-token",
      sessionToken: "orphaned-session-token",
    });
    await startPromise;

    expect(session.roomToken).toBeNull();
    expect(session.sessionToken).toBeNull();
    expect(observedTokens).toEqual([]);
    expect(disconnectCalls).toEqual([
      { sessionToken: "orphaned-session-token", room: "room-1" },
    ]);
  });

  test("recovers cleanly after transient heartbeat failure and swallows disconnect errors", async () => {
    let attempts = 0;
    const session = new PresenceSession({
      createSessionId: () => "sess-1",
      onRoomTokenChange: () => {},
      transport: {
        heartbeat: async () => {
          attempts += 1;
          if (attempts === 1) throw new Error("network blip");
          return { roomToken: "rt-1", sessionToken: "st-1" };
        },
        disconnect: async () => {
          throw new Error("room already deleted");
        },
      },
    });

    await session.start("room-1", "user-1", 10_000);
    expect(session.roomToken).toBeNull();

    await session.heartbeat();
    expect(session.roomToken).toBe("rt-1");
    expect(session.getBeaconPayload()).toEqual({ sessionToken: "st-1", room: "room-1" });

    // Double stop is idempotent and never rejects.
    await session.stop();
    await session.stop();
    expect(session.getBeaconPayload()).toBeNull();
  });

  test("coalesces concurrent heartbeats into at most one follow-up call", async () => {
    const first = deferred<PresenceHeartbeatResult>();
    let calls = 0;
    const session = new PresenceSession({
      createSessionId: () => "sess-1",
      onRoomTokenChange: () => {},
      transport: {
        heartbeat: async () => {
          calls += 1;
          if (calls === 1) return first.promise;
          return { roomToken: "rt-2", sessionToken: "st-2" };
        },
        disconnect: async () => {},
      },
    });

    const p1 = session.start("room-1", "user-1", 10_000);
    const p2 = session.heartbeat();
    const p3 = session.heartbeat();
    first.resolve({ roomToken: "rt-1", sessionToken: "st-1" });
    await Promise.all([p1, p2, p3]);

    expect(calls).toBe(2);
    expect(session.roomToken).toBe("rt-2");
    expect(session.sessionToken).toBe("st-2");
  });
});
