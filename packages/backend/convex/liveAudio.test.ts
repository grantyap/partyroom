import { convexTest } from "convex-test";
import { TokenVerifier } from "livekit-server-sdk";
import { afterEach, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import { authComponent } from "./auth";
import { defaultRoomMemberPermissions } from "./rooms.schema";
import schema from "./schema";
import { modules } from "./test.setup";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

test("issues signed, room-scoped mic grants and isolates host-only sessions", async () => {
  const t = convexTest(schema, modules);
  const { useMicrophone: _useMicrophone, ...legacy } = defaultRoomMemberPermissions;
  const roomId = await t.run((ctx) =>
    ctx.db.insert("rooms", {
      name: "stage",
      owner: "host",
      memberPermissions: legacy,
    }),
  );
  vi.stubEnv("LIVEKIT_URL", "");
  expect(await t.action(api.liveAudio.join, { roomId })).toBeNull();
  const secret = "a".repeat(32);
  vi.stubEnv("LIVEKIT_URL", "wss://example.com");
  vi.stubEnv("LIVEKIT_API_KEY", "test");
  vi.stubEnv("LIVEKIT_API_SECRET", secret);
  const user = vi.spyOn(authComponent, "getAuthUser").mockResolvedValue(null as never);
  await expect(t.action(api.liveAudio.join, { roomId })).rejects.toThrow("Unauthenticated");
  const join = async (id: string) => {
    user.mockResolvedValue({ _id: id, name: "Singer" } as never);
    const session = await t.action(api.liveAudio.join, { roomId });
    const claims = await new TokenVerifier("test", secret).verify(session!.token);
    expect(claims.sub).toMatch(new RegExp(`^${id}:`));
    return claims.video!;
  };
  const open = await join("guest");
  expect(open).toMatchObject({
    room: `partyroom-${roomId}-open`,
    roomJoin: true,
    canPublish: true,
    canSubscribe: true,
    canPublishData: false,
    canPublishSources: ["microphone"],
  });
  await t.run((ctx) =>
    ctx.db.patch(roomId, { memberPermissions: { ...legacy, useMicrophone: false } }),
  );
  const guest = await join("guest");
  expect(guest.room).not.toBe(open.room);
  expect(guest.canPublish).toBe(false);
  expect(guest.canPublishSources).toBeUndefined();
  expect(await join("host")).toMatchObject({ room: guest.room, canPublish: true });
});
