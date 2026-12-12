import { afterEach, expect, test, vi } from "vitest";
import { mediaTest } from "../../test/media";
import { api } from "../_generated/api";
import { authComponent } from "../auth";
import { defaultRoomMemberPermissions } from "../rooms.schema";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function setup(addToQueue = true) {
  const t = mediaTest();
  const roomId = await t.run((ctx) =>
    ctx.db.insert("rooms", {
      owner: "owner",
      name: "party",
      memberPermissions: { ...defaultRoomMemberPermissions, addToQueue },
    }),
  );
  vi.spyOn(authComponent, "getAuthUser").mockResolvedValue({ _id: "guest" } as never);
  const http = vi.fn<typeof fetch>();
  vi.stubGlobal("fetch", http);
  return { http, search: (query: string) => t.action(api.media.youtube.search, { roomId, query }) };
}

function response(items: unknown[]) {
  const sectionListRenderer = { contents: [{ itemSectionRenderer: { contents: items } }] };
  return Response.json({
    contents: { twoColumnSearchResultsRenderer: { primaryContents: { sectionListRenderer } } },
  });
}

test("checks guest queue permissions before sending a search to YouTube", async () => {
  const { http, search } = await setup(false);
  await expect(search("song")).rejects.toThrow("Unauthorized");
  expect(http).not.toHaveBeenCalled();
});

test("rejects blank or oversized queries before sending a request", async () => {
  const { http, search } = await setup();
  for (const query of ["   ", "x".repeat(201)]) {
    await expect(search(query)).rejects.toThrow("INVALID_SEARCH_QUERY");
  }
  expect(http).not.toHaveBeenCalled();
});

test("returns up to ten unique videos in order, skipping live, upcoming and malformed entries", async () => {
  const { http, search } = await setup();
  const video = {
    title: { runs: [{ text: "Artist" }, { text: " – Song" }] },
    ownerText: { runs: [{ text: "Channel" }] },
    lengthText: { simpleText: "3:28" },
  };
  const videos = Array.from({ length: 12 }, (_, i) => ({
    videoRenderer: { ...video, videoId: `video-id-${String(i).padStart(2, "0")}` },
  }));
  http.mockResolvedValue(
    response([
      {},
      { videoRenderer: { ...video, videoId: "bad?query=1" } },
      { videoRenderer: { ...video, videoId: "upcoming123", upcomingEventData: {} } },
      { videoRenderer: { ...video, videoId: "streaming12", lengthText: undefined } },
      videos[0],
      ...videos,
    ]),
  );
  const results = await search("  artist & song  ");
  expect(JSON.parse(String(http.mock.calls[0][1]?.body)).query).toBe("artist & song");
  expect(results.map((r) => r.videoId)).toEqual(
    videos.slice(0, 10).map((v) => v.videoRenderer.videoId),
  );
  expect(results[0]).toEqual({
    videoId: "video-id-00",
    title: "Artist – Song",
    channel: "Channel",
    duration: "3:28",
  });
});

test("distinguishes no matches from upstream errors and unexpected responses", async () => {
  const { http, search } = await setup();
  http
    .mockResolvedValueOnce(response([{}]))
    .mockResolvedValueOnce(new Response(null, { status: 429 }))
    .mockResolvedValueOnce(Response.json({}))
    .mockRejectedValueOnce(new Error("timeout"));
  await expect(search("song")).resolves.toEqual([]);
  for (let i = 0; i < 3; i++) {
    await expect(search("song")).rejects.toThrow("YOUTUBE_SEARCH_FAILED");
  }
});
