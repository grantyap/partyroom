import { createConvexHttpClient } from "@mmailaender/convex-better-auth-svelte/sveltekit";
import { api } from "@partyroom/backend/convex/_generated/api.js";
import { error } from "@sveltejs/kit";
import type { PageServerLoad } from "./$types";

export const load: PageServerLoad = async ({ params, parent }) => {
  const { roomName } = params;
  const { user } = await parent();

  if (!user) {
    return { room: null, user: null };
  }

  const client = createConvexHttpClient();
  const result = await client.mutation(api.rooms.recordRoomVisitByName, { name: roomName });

  if (result.status === "not_found") {
    error(404, "Not Found");
  }

  if (result.status === "premium_required") {
    return {
      room: null,
      user,
      premiumRequired: true,
    };
  }

  return {
    room: result.room,
    user,
    premiumRequired: false,
  };
};
