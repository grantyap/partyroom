<!--
@component
Provides shared playback data and actions to child `Playback.*` components.

This component does not render an element or apply layout styles. Put any
playback components inside it, and add your own wrapper when you need a grid,
spacing, or other layout.

@see `Playback.Player` for the video player.
@see `Playback.NowPlaying` for the current song.

@example
```svelte
<Playback.Root {roomId}>
  <div class="grid gap-5 lg:grid-cols-2">
    <Playback.Player />
    <Playback.Queue />
  </div>
</Playback.Root>
```
-->
<script lang="ts">
	import { OnlineTimingObject } from "#lib/timing/index.js";
	import { api } from "@partyroom/backend/convex/_generated/api.js";
	import type { Id } from "@partyroom/backend/convex/_generated/dataModel.js";
	import { formatRoomError } from "@partyroom/backend/convex/roomErrors";
	import { useAction, useMutation, useQuery } from "convex-svelte";
	import { onMount, type Snippet } from "svelte";
	import type { OverlayMessage } from "../types";
	import { setPlaybackContext } from "./context.svelte";

	let {
		roomId,
		overlayMessages,
		children,
	}: {
		roomId: Id<"rooms">;
		overlayMessages?: OverlayMessage[];
		children?: Snippet;
	} = $props();

	const playback = useQuery(api.playback.get, () => ({ roomId }));
	const roomMedia = useQuery(api.media.jobs.listRoomMedia, () => ({
		roomId,
		queuedOnly: true,
	}));
	const serverClock = useAction(api.playback.clock);
	const updateTiming = useMutation(api.playback.update);
	let error = $state<string | null>(null);
	const currentKey = $derived(playback.data?.current?._id);

	$effect(() => {
		currentKey;
		error = null;
	});

	async function readClock(): Promise<{ timestamp: number }> {
		try {
			const response = await fetch("/api/clock", { cache: "no-store" });
			if (response.ok) {
				const data = (await response.json()) as { timestamp?: unknown };
				if (typeof data.timestamp === "number" && Number.isFinite(data.timestamp)) {
					return { timestamp: data.timestamp };
				}
			}
		} catch {
			// Fall back to the Convex clock action when the local clock route is unavailable.
		}
		return serverClock({});
	}

	const timing = new OnlineTimingObject({
		playStartDelaySeconds: 0,
		getProviderState: () =>
			playback.data
				? {
						vector: playback.data.playback.vector,
						revision: playback.data.playback.revision,
					}
				: undefined,
		readProviderClock: readClock,
		updateProvider: async (vector, { playStartDelaySeconds }) => {
			const requestKey = playback.data?.current?._id;
			if (!requestKey) throw new Error("Nothing is playing");
			try {
				await updateTiming({
					roomId,
					currentKey: requestKey,
					vector,
					playStartDelaySeconds,
				});
				if (playback.data?.current?._id === requestKey) error = null;
			} catch (cause) {
				if (playback.data?.current?._id === requestKey) {
					error = formatRoomError(cause, "Unable to update playback");
				}
				throw cause;
			}
		},
	});

	const mediaById = $derived(
		new Map((roomMedia.data ?? []).map((media) => [media._id, media])),
	);
	const currentMedia = $derived.by(() => {
		const current = playback.data?.current;
		if (!current) return undefined;

		const detail = mediaById.get(current.roomMedia);
		return {
			_id: current.roomMedia,
			title: current.title,
			duration: current.durationSeconds ?? undefined,
			finalUrl: current.finalUrl,
			instrumentalUrl: current.instrumentalUrl,
			lyrics: detail?.lyrics ?? [],
			enrichmentState: detail?.enrichmentState ?? null,
			steps: detail?.steps ?? [],
			selectedLyricsId: detail?.selectedLyricsId,
			lyricsOffsetMs: detail?.lyricsOffsetMs ?? 0,
		};
	});

	setPlaybackContext({
		roomId: () => roomId,
		playback: () => playback.data,
		mediaById: () => mediaById,
		currentMedia: () => currentMedia,
		overlayMessages: () => overlayMessages,
		error: () => error,
		timing,
	});

	onMount(() => timing.start());
</script>

{@render children?.()}
