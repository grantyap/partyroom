export type PresenceHeartbeatResult = {
  roomToken: string;
  sessionToken: string;
};

export type PresenceTransport = {
  heartbeat: (args: {
    room: string;
    session: string;
    interval: number;
  }) => Promise<PresenceHeartbeatResult>;
  disconnect: (args: { sessionToken: string; room: string }) => Promise<unknown>;
};

export type PresenceSessionOptions = {
  transport: PresenceTransport;
  createSessionId: () => string;
  onRoomTokenChange: (roomToken: string | null) => void;
};

/**
 * Coordinates presence heartbeat and disconnect mutations with strict generation
 * fencing so out-of-order responses from a previous room or session can never
 * overwrite or orphan the active session.
 */
export class PresenceSession {
  readonly #transport: PresenceTransport;
  readonly #createSessionId: () => string;
  readonly #onRoomTokenChange: (roomToken: string | null) => void;

  #generation = 0;
  #roomId: string | null = null;
  #userId: string | null = null;
  #intervalMs = 10_000;
  #sessionId: string | null = null;
  #sessionToken: string | null = null;
  #roomToken: string | null = null;
  #activeRoomId: string | null = null;
  #heartbeatInFlight = false;
  #heartbeatQueued = false;

  constructor(options: PresenceSessionOptions) {
    this.#transport = options.transport;
    this.#createSessionId = options.createSessionId;
    this.#onRoomTokenChange = options.onRoomTokenChange;
  }

  get roomToken() {
    return this.#roomToken;
  }

  get sessionToken() {
    return this.#sessionToken;
  }

  get activeRoomId() {
    return this.#activeRoomId;
  }

  getBeaconPayload(): { sessionToken: string; room: string } | null {
    if (!this.#sessionToken) return null;
    const room = this.#activeRoomId ?? this.#roomId;
    if (!room) return null;
    return { sessionToken: this.#sessionToken, room };
  }

  start(roomId: string, userId: string, intervalMs: number): Promise<void> {
    this.#invalidateAndDisconnectCurrent();
    this.#roomId = roomId;
    this.#userId = userId;
    this.#intervalMs = intervalMs;
    this.#sessionId = this.#createSessionId();
    return this.heartbeat();
  }

  stop(): Promise<void> {
    this.#roomId = null;
    this.#userId = null;
    this.#sessionId = null;
    return this.#invalidateAndDisconnectCurrent();
  }

  async heartbeat(): Promise<void> {
    if (!this.#roomId || !this.#userId || !this.#sessionId) return;
    if (this.#heartbeatInFlight) {
      this.#heartbeatQueued = true;
      return;
    }

    this.#heartbeatInFlight = true;
    try {
      do {
        this.#heartbeatQueued = false;
        const generation = this.#generation;
        const room = this.#roomId;
        const user = this.#userId;
        const session = this.#sessionId;
        const interval = this.#intervalMs;
        if (!room || !user || !session) break;

        let result: PresenceHeartbeatResult;
        try {
          result = await this.#transport.heartbeat({ room, session, interval });
        } catch {
          // Transient network/auth failures recover on the next scheduled heartbeat.
          continue;
        }

        if (generation !== this.#generation) {
          // Session changed or stopped while the heartbeat was in flight; clean up
          // the orphaned server session without touching the new generation's state.
          void this.#safeDisconnect(result.sessionToken, room);
          continue;
        }

        this.#sessionToken = result.sessionToken;
        this.#activeRoomId = room;
        if (this.#roomToken !== result.roomToken) {
          this.#roomToken = result.roomToken;
          this.#onRoomTokenChange(result.roomToken);
        }
      } while (this.#heartbeatQueued);
    } finally {
      this.#heartbeatInFlight = false;
    }
  }

  #invalidateAndDisconnectCurrent(): Promise<void> {
    this.#generation += 1;
    this.#heartbeatQueued = false;

    const sessionToken = this.#sessionToken;
    const activeRoomId = this.#activeRoomId ?? this.#roomId;

    this.#sessionToken = null;
    this.#activeRoomId = null;
    if (this.#roomToken !== null) {
      this.#roomToken = null;
      this.#onRoomTokenChange(null);
    }

    if (!sessionToken || !activeRoomId) {
      return Promise.resolve();
    }
    return this.#safeDisconnect(sessionToken, activeRoomId);
  }

  async #safeDisconnect(sessionToken: string, room: string): Promise<void> {
    try {
      await this.#transport.disconnect({ sessionToken, room });
    } catch {
      // Best-effort disconnect; server presence timeout still cleans up stale sessions.
    }
  }
}
