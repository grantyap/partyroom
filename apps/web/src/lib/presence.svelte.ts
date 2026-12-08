import { api } from "@partyroom/backend/convex/_generated/api.js";
import type { Id } from "@partyroom/backend/convex/_generated/dataModel.js";
import { getConvexClient } from "convex-svelte";
import type { FunctionReturnType } from "convex/server";
import { createUuidInAnyContext } from "./context-uuid";
import { PresenceSession } from "./presence-session";

/**
 * Presence state for a user within the given room.
 */
export type PresenceState = FunctionReturnType<(typeof api.presence)["list"]>[number];

/**
 * State class for maintaining presence state.
 * This class is designed to be efficient and only sends a message to users
 * whenever a member joins or leaves the room, not on every heartbeat.
 *
 * @see Adapted from {@link https://github.com/get-convex/presence/blob/main/src/react/index.ts}
 */
export class Presence {
  readonly #client = getConvexClient();

  readonly #roomId: () => string | null;
  readonly #userId: () => string | null;
  readonly #intervalMs;
  readonly #convexUrl?: string;
  readonly #session: PresenceSession;

  #roomToken = $state<string | null>(null);
  #interval: ReturnType<typeof setInterval> | null = null;
  #state = $state<PresenceState[]>();

  constructor({
    roomId,
    userId,
    interval = 10_000,
    convexUrl,
  }: {
    roomId: string | null | (() => string | null);
    userId: string | null | (() => string | null);
    interval?: number;
    convexUrl?: string;
  }) {
    this.#roomId = typeof roomId === "function" ? roomId : () => roomId;
    this.#userId = typeof userId === "function" ? userId : () => userId;
    this.#intervalMs = interval;
    this.#convexUrl = convexUrl;

    this.#session = new PresenceSession({
      createSessionId: createUuidInAnyContext,
      onRoomTokenChange: (token) => {
        this.#roomToken = token;
      },
      transport: {
        heartbeat: ({ room, session, interval: heartbeatInterval }) =>
          this.#client.mutation(api.presence.heartbeat, {
            room: room as Id<"rooms">,
            session,
            interval: heartbeatInterval,
          }),
        disconnect: ({ sessionToken, room }) =>
          this.#client.mutation(api.presence.disconnect, {
            sessionToken,
            room: room as Id<"rooms">,
          }),
      },
    });

    $effect(() => {
      // Restart whenever room/user/interval changes.
      $effect(() => {
        const currentRoomId = this.roomId;
        const currentUserId = this.userId;
        const currentInterval = this.interval;

        if (!currentRoomId || !currentUserId) {
          this.#state = undefined;
          this.#stopHeartbeat();
          void this.#session.stop();
          return;
        }

        void this.#session.start(currentRoomId, currentUserId, currentInterval);
        this.#startHeartbeat();

        return () => {
          this.#stopHeartbeat();
          void this.#session.stop();
        };
      });

      // Subscribe to presence list.
      $effect(() => {
        if (!this.#roomToken) {
          this.#state = undefined;
          return;
        }

        return this.#client.onUpdate(api.presence.list, { roomToken: this.#roomToken }, (users) => {
          this.#state = [...users].sort((a, b) => {
            if (a.userId === this.userId) return -1;
            if (b.userId === this.userId) return 1;
            return 0;
          });
        });
      });

      // Unload.
      const onUnload = () => {
        const payload = this.#session.getBeaconPayload();
        if (!payload) return;

        navigator.sendBeacon(
          `${this.convexUrl}/api/mutation`,
          new Blob(
            [
              JSON.stringify({
                path: "presence:disconnect",
                args: payload,
              }),
            ],
            { type: "application/json" },
          ),
        );
      };

      window.addEventListener("beforeunload", onUnload);

      return () => {
        window.removeEventListener("beforeunload", onUnload);

        this.#stopHeartbeat();
        void this.#session.stop();
      };
    });
  }

  get roomId() {
    return this.#roomId();
  }

  get userId() {
    return this.#userId();
  }

  get interval() {
    return this.#intervalMs;
  }

  get convexUrl() {
    return this.#convexUrl ?? this.#client.client.url;
  }

  get current() {
    return this.#state;
  }

  #startHeartbeat() {
    this.#stopHeartbeat();

    this.#interval = setInterval(() => {
      void this.#session.heartbeat();
    }, this.interval);
  }

  #stopHeartbeat() {
    if (this.#interval) {
      clearInterval(this.#interval);
      this.#interval = null;
    }
  }
}
