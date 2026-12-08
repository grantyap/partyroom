import { v } from "convex/values";
import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { action } from "../_generated/server";
import { roomError, roomErrorCodes } from "../roomErrors";
import { encryptSourceUrl, hashRequest } from "./crypto";

export const requestMedia = action({
  args: { roomId: v.id("rooms"), url: v.string() },
  returns: v.object({
    jobId: v.id("mediaJobs"),
    roomMediaId: v.id("roomMedia"),
    created: v.boolean(),
  }),
  handler: async (
    ctx,
    { roomId, url },
  ): Promise<{
    jobId: Id<"mediaJobs">;
    roomMediaId: Id<"roomMedia">;
    created: boolean;
  }> => {
    if (url.length > 8_192) {
      throw roomError(roomErrorCodes.INVALID_MEDIA_URL, "Media URL is too long");
    }
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      throw roomError(roomErrorCodes.INVALID_MEDIA_URL, "Enter a valid HTTP or HTTPS media URL");
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw roomError(
        roomErrorCodes.INVALID_MEDIA_URL,
        "Only HTTP and HTTPS media URLs are accepted",
      );
    }
    const requestedBy: string = await ctx.runQuery(internal.media.jobs.authorizeRequest, {
      roomId,
    });
    const [{ encryptedSource, sourceIv }, requestKey] = await Promise.all([
      encryptSourceUrl(url),
      hashRequest(url),
    ]);
    const { jobId, roomMediaId, created } = await ctx.runMutation(internal.media.jobs.request, {
      roomId,
      requestedBy,
      requestKey,
      encryptedSource,
      sourceIv,
    });
    return { jobId, roomMediaId, created };
  },
});
