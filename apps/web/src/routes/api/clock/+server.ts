import { json } from "@sveltejs/kit";
import type { RequestHandler } from "./$types";

export const GET: RequestHandler = () =>
  json(
    { timestamp: Date.now() / 1_000 },
    {
      headers: {
        "cache-control": "no-store",
      },
    },
  );
