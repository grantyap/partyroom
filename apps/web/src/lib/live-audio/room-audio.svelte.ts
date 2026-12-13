import type { RemoteAudioTrack, Room } from "livekit-client";
import type { FunctionReturnType } from "convex/server";
import type { api } from "@partyroom/backend/convex/_generated/api";
import { createVocalChain } from "./effects";
import { Microphone } from "./microphone";

type Credentials = FunctionReturnType<typeof api.liveAudio.join>;
interface Singer {
  identity: string;
  name: string;
  track: RemoteAudioTrack;
}

// This session lasts for the room, independently of songs, transposition and player remounts.
export class RoomAudio {
  status = $state<"off" | "connecting" | "connected" | "failed">("off");
  mic = $state<"muted" | "starting" | "live">("muted");
  canPublish = $state(false);
  blocked = $state(false);
  error = $state("");
  chain = $state(createVocalChain());
  singers = $state.raw<Singer[]>([]);
  speaking = $state.raw<string[]>([]);
  #room?: Room;
  #capture?: Microphone;
  #published?: MediaStreamTrack;
  #disposed = false;
  #volumes = new Map<string, number>();

  constructor(
    private readonly join: () => Promise<Credentials>,
    private readonly open: boolean,
  ) {}

  async connect() {
    if (this.#disposed || this.status === "connecting" || this.#room) return;
    if (this.status === "failed") this.status = "connecting";
    try {
      const credentials = await this.join();
      if (this.#disposed) return;
      if (!credentials) {
        this.status = "off";
        return;
      }
      if (credentials.open !== this.open) throw new Error("Room permissions changed");
      this.status = "connecting";
      this.canPublish = credentials.canPublish;
      const { Room, RoomEvent, Track, RemoteAudioTrack } = await import("livekit-client");
      if (this.#disposed) return;
      const room = new Room({ webAudioMix: true });
      this.#room = room;
      room.on(RoomEvent.TrackSubscribed, (track, publication, participant) => {
        if (
          this.#room !== room ||
          !(track instanceof RemoteAudioTrack) ||
          publication.source !== Track.Source.Microphone
        )
          return;
        track.attach();
        const { identity, name } = participant;
        track.setVolume(this.#volumes.get(identity) ?? 1);
        this.singers = [...this.singers, { identity, name: name || "Guest", track }];
      });
      room.on(RoomEvent.TrackUnsubscribed, (track) => {
        track.detach();
        this.singers = this.singers.filter((singer) => singer.track !== track);
      });
      room.on(RoomEvent.ActiveSpeakersChanged, (participants) => {
        this.speaking = participants.map((p) => p.identity);
      });
      room.on(RoomEvent.AudioPlaybackStatusChanged, () => {
        this.blocked = !room.canPlaybackAudio;
      });
      room.on(RoomEvent.ParticipantDisconnected, ({ identity }) => {
        this.#volumes.delete(identity);
      });
      room.on(RoomEvent.Reconnecting, () => {
        this.mute();
        this.status = "connecting";
      });
      room.on(RoomEvent.Reconnected, () => {
        this.status = "connected";
      });
      room.on(RoomEvent.Disconnected, () => {
        if (this.#room === room) this.#failed();
      });
      await room.connect(credentials.url, credentials.token);
      if (this.#room !== room) {
        await room.disconnect();
        return;
      }
      this.status = "connected";
      this.blocked = !room.canPlaybackAudio;
    } catch {
      if (!this.#disposed) this.#failed();
    }
  }

  #failed() {
    this.#leave();
    this.status = "failed";
  }

  async enableSound() {
    try {
      await this.#room?.startAudio();
    } catch {
      this.blocked = true;
    }
  }

  setVolume(singer: Singer, volume: number) {
    this.#volumes.set(singer.identity, volume);
    singer.track.setVolume(volume);
  }

  updateEffect(index: number) {
    this.#capture?.update(index, this.chain[index]);
  }

  async unmute() {
    const room = this.#room;
    if (!room || !this.canPublish || this.status !== "connected" || this.#capture) return;
    this.error = "";
    if (!navigator.mediaDevices?.getUserMedia || !window.AudioContext) {
      this.error = "Microphone access requires HTTPS or localhost and a compatible browser.";
      return;
    }
    let capture: Microphone | undefined;
    try {
      capture = new Microphone();
      this.#capture = capture;
      this.mic = "starting";
      void this.enableSound();
      const track = await capture.start(this.chain, () => {
        if (this.#capture !== capture) return;
        this.mute();
        this.error = "Microphone disconnected. Check your input and unmute again.";
      });
      const { Track } = await import("livekit-client");
      if (!track || this.#capture !== capture) return;
      await room.localParticipant.publishTrack(track, {
        source: Track.Source.Microphone,
        dtx: false,
        audioPreset: { maxBitrate: 96000 },
      });
      if (this.#capture !== capture) {
        if (room === this.#room) await room.localParticipant.unpublishTrack(track);
        return;
      }
      this.#published = track;
      this.mic = "live";
    } catch (error) {
      if (capture !== this.#capture) return;
      this.mute();
      this.error =
        error instanceof DOMException && error.name === "NotAllowedError"
          ? "Allow microphone access in your browser, then unmute."
          : "Couldn’t start your mic. Check your input and try again.";
    }
  }

  mute() {
    this.#capture?.stop();
    this.#capture = undefined;
    this.mic = "muted";
    if (this.#published) {
      void this.#room?.localParticipant.unpublishTrack(this.#published).catch(() => {});
      this.#published = undefined;
    }
  }

  #leave() {
    // Disconnect already unpublishes tracks. Avoid renegotiating while closing.
    const room = this.#room;
    this.#room = undefined;
    this.mute();
    for (const { track } of this.singers) track.detach();
    this.singers = [];
    this.speaking = [];
    this.blocked = false;
    this.error = "";
    room?.removeAllListeners();
    void room?.disconnect();
  }

  dispose() {
    this.#disposed = true;
    this.#leave();
  }
}
