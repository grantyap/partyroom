import { createConvexHttpClient } from "@mmailaender/convex-better-auth-svelte/sveltekit";
import { api } from "@partyroom/backend/convex/_generated/api.js";
import { parseRoomError, roomErrorCodes } from "@partyroom/backend/convex/roomErrors";
import { error } from "@sveltejs/kit";
import type { PageServerLoad } from "./$types";

export const load: PageServerLoad = async ({ params, parent }) => {
  const { roomName } = params;
  const { user } = await parent();

  if (!user) {
    return { room: null, user: null };
  }

  const client = createConvexHttpClient();

  const room = await (async () => {
    try {
      return await client.mutation(api.rooms.recordRoomVisitByName, { name: roomName });
    } catch (err) {
      const roomErr = parseRoomError(err);
      if (roomErr?.code === roomErrorCodes.PREMIUM_REQUIRED) {
        return null;
      }
      if (roomErr?.code === roomErrorCodes.ROOM_NOT_FOUND) {
        error(404, "Not Found");
      }

      throw err;
    }
  })();

  return {
    room,
    user,
    premiumRequired: room === null,
  };
};
