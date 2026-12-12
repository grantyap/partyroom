import { untrack } from "svelte";
import { PUBLIC_CONVEX_URL } from "$app/env/public";
import { browserReachableServiceUrl } from "#lib/service-url.js";
import {
  findKaraokeCue,
  lyricsIntoCues,
  parseLyricObservations,
  resolveKaraokeOverlay,
  type KaraokeCue,
  type KaraokeOverlayState,
  type LyricsTrack,
} from "#lib/karaoke.js";

export type KaraokeLyricsStateOptions = {
  getSongKey?: () => string | null | undefined;
  getLyrics: () => LyricsTrack[];
  getSelectedLyricsId: () => string | null | undefined;
  getLyricsOffsetMs: () => number | undefined;
  getCurrentTime: () => number;
};

function isUsableLyricsTrack(track: LyricsTrack) {
  return track.content.kind === "url"
    ? track.content.url.length > 0
    : track.content.observations.length > 0;
}

/**
 * Loads the selected lyrics track and derives the cue currently addressed by
 * the shared playback clock. Consumers can use the same state for overlays and
 * full-page lyric views.
 */
export class KaraokeLyricsState {
  #cues = $state<KaraokeCue[]>([]);
  #loadedTiming = $state<"word" | "line">("line");
  #loadedSongKey: string | null | undefined = undefined;
  #isLoading = $state(false);
  #error = $state<string | null>(null);

  constructor(private readonly options: KaraokeLyricsStateOptions) {
    // Query updates can replace track objects even when only the offset changed.
    // A primitive key keeps loading tied to the actual source, not object identity.
    const sourceKey = $derived.by(() => {
      const songKey = this.options.getSongKey?.() ?? null;
      const track = this.selectedLyrics;
      return track
        ? JSON.stringify([songKey, track.id, track.content, track.timing])
        : `${songKey}:none`;
    });

    $effect(() => {
      sourceKey;
      const songKey = untrack(() => this.options.getSongKey?.() ?? null);
      const track = untrack(() => this.selectedLyrics);
      const isSameSongUpgrade = untrack(
        () =>
          Boolean(track) &&
          songKey !== null &&
          songKey === this.#loadedSongKey &&
          this.#cues.length > 0,
      );

      this.#error = null;
      if (!track) {
        this.#cues = [];
        this.#loadedTiming = "line";
        this.#loadedSongKey = songKey;
        this.#isLoading = false;
        return;
      }

      if (!isSameSongUpgrade) {
        this.#cues = [];
        this.#loadedTiming = track.timing;
      }

      this.#isLoading = true;
      if (track.content.kind === "inline") {
        this.#cues = lyricsIntoCues(track.content.observations, track.timing);
        this.#loadedTiming = track.timing;
        this.#loadedSongKey = songKey;
        this.#isLoading = false;
        return;
      }

      const controller = new AbortController();
      void fetch(browserReachableServiceUrl(track.content.url, PUBLIC_CONVEX_URL), {
        signal: controller.signal,
      })
        .then((response) => {
          if (!response.ok) {
            throw new Error(`Unable to load lyrics: HTTP ${response.status}`);
          }
          return response.json();
        })
        .then((document: unknown) => {
          if (controller.signal.aborted) return;
          this.#cues = lyricsIntoCues(parseLyricObservations(document), track.timing);
          this.#loadedTiming = track.timing;
          this.#loadedSongKey = songKey;
        })
        .catch((cause: unknown) => {
          if (cause instanceof DOMException && cause.name === "AbortError") return;
          this.#error = cause instanceof Error ? cause.message : "Unable to load lyrics";
          console.error("Unable to load karaoke lyrics", cause);
        })
        .finally(() => {
          if (!controller.signal.aborted) this.#isLoading = false;
        });

      return () => controller.abort();
    });
  }

  get availableLyrics() {
    return this.options.getLyrics().filter(isUsableLyricsTrack);
  }

  get selectedLyrics() {
    return (
      this.availableLyrics.find(({ id }) => id === this.options.getSelectedLyricsId()) ??
      this.availableLyrics[0]
    );
  }

  get captionsUrl() {
    return (
      this.selectedLyrics?.captionsUrl ??
      this.availableLyrics.find(({ captionsUrl }) => captionsUrl)?.captionsUrl
    );
  }

  get lyricsOffsetMs() {
    const sharedOffsetMs = this.options.getLyricsOffsetMs();
    return sharedOffsetMs !== undefined
      ? sharedOffsetMs
      : (this.selectedLyrics?.suggestedOffsetMs ?? 0);
  }

  get cues() {
    return this.#cues;
  }

  get isLoading() {
    return this.#isLoading;
  }

  get error() {
    return this.#error;
  }

  readonly #offsetSeconds = $derived(
    (Number.isFinite(this.lyricsOffsetMs) ? this.lyricsOffsetMs : 0) / 1_000,
  );
  readonly #adjustedTime = $derived(this.currentTime - this.#offsetSeconds);
  readonly #activeCueIndex = $derived(findKaraokeCue(this.#cues, this.#adjustedTime));
  readonly #activeCue = $derived(
    this.#activeCueIndex >= 0 ? this.#cues[this.#activeCueIndex] : undefined,
  );
  readonly #nextCue = $derived(
    this.#activeCueIndex >= 0 ? this.#cues[this.#activeCueIndex + 1] : undefined,
  );
  readonly #overlay: KaraokeOverlayState = $derived(
    resolveKaraokeOverlay(this.#cues, this.#adjustedTime, {
      timelineStart: -this.#offsetSeconds,
    }),
  );

  get currentTime() {
    return this.options.getCurrentTime();
  }

  get adjustedTime() {
    return this.#adjustedTime;
  }

  get activeCueIndex() {
    return this.#activeCueIndex;
  }

  get activeCue() {
    return this.#activeCue;
  }

  get nextCue() {
    return this.#nextCue;
  }

  get overlay() {
    return this.#overlay;
  }

  get wordTiming() {
    return this.#loadedTiming === "word";
  }
}
