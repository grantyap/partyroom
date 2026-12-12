import { v, type Infer } from "convex/values";
import { z } from "zod";
import { internal } from "../_generated/api";
import { action } from "../_generated/server";
import { roomError, roomErrorCodes } from "../roomErrors";

const searchResult = v.object({
  videoId: v.string(),
  title: v.string(),
  channel: v.string(),
  duration: v.string(),
});
type SearchResult = Infer<typeof searchResult>;

// Only request the fields needed by the picker from YouTube's web search endpoint.
const fields =
  "contents/twoColumnSearchResultsRenderer/primaryContents/sectionListRenderer/contents/" +
  "itemSectionRenderer/contents/videoRenderer(videoId,title/runs/text,ownerText/runs/text," +
  "lengthText/simpleText,upcomingEventData)";

const textRuns = z
  .object({ runs: z.array(z.object({ text: z.string() })) })
  .transform(({ runs }) =>
    runs
      .map((run) => run.text)
      .join("")
      .trim(),
  )
  .pipe(z.string().min(1));
const video = z.object({
  videoId: z.string().regex(/^[a-zA-Z0-9_-]{11}$/),
  title: textRuns,
  ownerText: textRuns,
  // Live streams have no duration. Premieres may have one before they are playable.
  lengthText: z.object({ simpleText: z.string().min(1) }),
  upcomingEventData: z.undefined().optional(),
});

export async function fetchYouTubeVideos(query: string): Promise<SearchResult[]> {
  const url = new URL(
    "/youtubei/v1/search",
    process.env.YOUTUBE_ORIGIN || "https://www.youtube.com",
  );
  url.searchParams.set("fields", fields);
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      context: { client: { clientName: "WEB", clientVersion: "2.20261210.10.00", hl: "en" } },
      query,
      params: "EgIQAQ==", // Videos only
    }),
    signal: AbortSignal.timeout(8_000),
  });
  if (!response.ok) throw new Error(`YouTube search failed with HTTP ${response.status}`);
  const data = await response.json();
  const sections =
    data?.contents?.twoColumnSearchResultsRenderer?.primaryContents?.sectionListRenderer?.contents;
  if (!Array.isArray(sections)) throw new Error("Invalid YouTube search response");

  const results = new Map<string, SearchResult>();
  for (const section of sections) {
    const items = section?.itemSectionRenderer?.contents;
    if (!Array.isArray(items)) continue;
    for (const item of items) {
      const parsed = video.safeParse(item?.videoRenderer);
      if (!parsed.success) continue;
      const { videoId, title, ownerText, lengthText } = parsed.data;
      results.set(videoId, { videoId, title, channel: ownerText, duration: lengthText.simpleText });
      if (results.size === 10) return [...results.values()];
    }
  }
  return [...results.values()];
}

export const search = action({
  args: { roomId: v.id("rooms"), query: v.string() },
  returns: v.array(searchResult),
  handler: async (ctx, { roomId, query }): Promise<SearchResult[]> => {
    await ctx.runQuery(internal.media.jobs.authorizeRequest, { roomId });
    const term = query.trim();
    if (!term || term.length > 200) {
      throw roomError(roomErrorCodes.INVALID_SEARCH_QUERY, "Enter between 1 and 200 characters.");
    }
    try {
      return await fetchYouTubeVideos(term);
    } catch {
      throw roomError(
        roomErrorCodes.YOUTUBE_SEARCH_FAILED,
        "YouTube search is unavailable. Try again or paste a video link in the queue.",
      );
    }
  },
});
