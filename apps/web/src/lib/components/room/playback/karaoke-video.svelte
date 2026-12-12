<script lang="ts">
	import { PUBLIC_CONVEX_URL } from "$app/env/public";
	import { Button } from "#lib/components/ui/button/index.js";
	import type { LyricsTrack } from "#lib/karaoke.js";
	import { SyncedMediaPlayback } from "#lib/synced-playback/index.js";
	import type { OnlineTimingObject } from "#lib/timing/index.js";
	import { browserReachableServiceUrl } from "#lib/service-url.js";
	import { RefreshCw } from "@lucide/svelte";
	import {
		isVideoProvider,
		type MediaProviderAdapter,
	} from "vidstack";
	import type { MediaPlayerElement } from "vidstack/elements";
	import "vidstack/player";
	import "vidstack/player/ui";
	import ChatOverlay from "../chat/chat-overlay.svelte";
	import type { OverlayMessage } from "../types";
	import { KaraokeLyricsState } from "./karaoke-lyrics-state.svelte";
	import KaraokeLyricsOverlay from "./karaoke-lyrics-overlay.svelte";
	import KaraokeVideoControls from "./karaoke-video-controls.svelte";
	import PlayerSettings from "./player-settings.svelte";

	type Props = {
		src: string;
		instrumentalSrc?: string | null;
		transposeSemitones?: number;
		onTranspose?: (semitones: number) => void;
		transposePending?: boolean;
		transposeError?: string | null;
		lyrics?: LyricsTrack[];
		title?: string | null;
		class?: string;
		selectedLyricsId?: string | null;
		lyricsOffsetMs?: number;
		onLyricsChange?: (lyricsId: string, offsetMs: number) => void | Promise<void>;
		settingsKey?: string;
		lyricsState?: KaraokeLyricsState;
		timing?: OnlineTimingObject;
		canControl?: boolean;
		onEnded?: () => void;
		onSkip?: () => void;
		fullscreen?: boolean;
		onToggleFullscreen?: () => void;
		overlayMessages?: OverlayMessage[];
	};

	let {
		src,
		instrumentalSrc,
		transposeSemitones = 0,
		onTranspose,
		transposePending = false,
		transposeError,
		lyrics = [],
		title,
		class: className = "",
		selectedLyricsId: sharedSelectedLyricsId,
		lyricsOffsetMs: sharedLyricsOffsetMs,
		onLyricsChange,
		settingsKey,
		lyricsState: sharedLyricsState,
		timing,
		canControl = true,
		onEnded,
		onSkip,
		fullscreen = false,
		onToggleFullscreen,
		overlayMessages,
	}: Props = $props();

	let video = $state<HTMLVideoElement>();
	let playerElement = $state<MediaPlayerElement>();
	const hasSettings = $derived(Boolean(onTranspose || onLyricsChange));
	let standaloneCurrentTime = $state(0);
	let animationFrame: number | undefined;
	// The shared state is supplied by Playback.Player and remains stable for this player.
	// svelte-ignore state_referenced_locally
	const localLyricsState = sharedLyricsState
		? undefined
		: new KaraokeLyricsState({
				getSongKey: () => settingsKey ?? src,
				getLyrics: () => lyrics,
				getSelectedLyricsId: () => sharedSelectedLyricsId,
				getLyricsOffsetMs: () => sharedLyricsOffsetMs,
				getCurrentTime: () => standaloneCurrentTime,
			});
	const lyricsState = $derived(sharedLyricsState ?? localLyricsState);
	const playbackSync = new SyncedMediaPlayback({
		getElement: () => video,
		getTimingObject: () => timing,
		getAudioUrl: () => instrumentalUrl,
		getTransposeSemitones: () => transposeSemitones,
		canControl: () => canControl,
		onSkip: () => onSkip?.(),
		alignmentToleranceSeconds: 0.01,
	});

	const availableLyrics = $derived(lyricsState?.availableLyrics ?? []);
	const captionsUrl = $derived(
		lyricsState?.captionsUrl ??
			availableLyrics.find(({ captionsUrl }) => captionsUrl)?.captionsUrl,
	);
	const videoUrl = $derived(browserReachableServiceUrl(src, PUBLIC_CONVEX_URL));
	const instrumentalUrl = $derived(instrumentalSrc
		? browserReachableServiceUrl(instrumentalSrc, PUBLIC_CONVEX_URL)
		: undefined);
	const publicCaptionsUrl = $derived(
		captionsUrl
			? browserReachableServiceUrl(captionsUrl, PUBLIC_CONVEX_URL)
			: undefined,
	);
	const adjustedTime = $derived(lyricsState?.adjustedTime ?? 0);
	const overlay = $derived(
		lyricsState?.overlay ?? { status: "hidden" as const, countdown: null },
	);
	const appliedSemitones = $derived(playbackSync.appliedSemitones);
	const transpositionLabel = $derived(appliedSemitones === 0
		? "Original"
		: `${appliedSemitones > 0 ? "+" : ""}${appliedSemitones} ${Math.abs(appliedSemitones) === 1 ? "semitone" : "semitones"}`);

	function updateTime() {
		if (sharedLyricsState) return;
		standaloneCurrentTime = timing?.query()?.position ?? video?.currentTime ?? 0;
	}

	function trackPlayback() {
		if (sharedLyricsState) return;
		updateTime();
		if (
			timing
				? timing.query()?.velocity === 1
				: video && !video.paused && !video.ended
		) {
			animationFrame = requestAnimationFrame(trackPlayback);
		}
	}

	function startTracking() {
		if (sharedLyricsState) return;
		if (animationFrame !== undefined) cancelAnimationFrame(animationFrame);
		trackPlayback();
	}

	function stopTracking() {
		if (sharedLyricsState) return;
		if (animationFrame !== undefined) cancelAnimationFrame(animationFrame);
		animationFrame = undefined;
		updateTime();
	}

	function setProvider(provider: MediaProviderAdapter | null) {
		video = isVideoProvider(provider) ? provider.video : undefined;
	}

	function listenForPlayerEvents(node: HTMLElement) {
		const player = node as MediaPlayerElement;
		playerElement = player;
		const listeners = {
			"provider-change": (event: Event) =>
				setProvider((event as CustomEvent<MediaProviderAdapter | null>).detail),
			"loaded-metadata": () => {
				updateTime();
			},
			play: startTracking,
			pause: stopTracking,
			"time-update": () => {
				if (!timing) updateTime();
			},
			ended: () => {
				// Vidstack can emit ended at time zero while restoring a paused room.
				// Only the current video reaching its end should advance the shared queue.
				if (!video?.ended) return;
				stopTracking();
				onEnded?.();
			},
		};
		for (const [type, listener] of Object.entries(listeners)) {
			node.addEventListener(type, listener);
		}
		const controlRequestTypes = [
			"media-play-request",
			"media-pause-request",
			"media-seeking-request",
			"media-seek-request",
		] as const;
		for (const type of controlRequestTypes) {
			node.addEventListener(type, playbackSync.handleControlRequest, true);
		}
		setProvider(player.provider);
		return {
			destroy() {
				playerElement = undefined;
				for (const [type, listener] of Object.entries(listeners)) {
					node.removeEventListener(type, listener);
				}
				for (const type of controlRequestTypes) {
					node.removeEventListener(
						type,
						playbackSync.handleControlRequest,
						true,
					);
				}
			},
		};
	}

	$effect(() => {
		if (!timing || sharedLyricsState) return;
		timing.changeRevision;
		updateTime();
		if (timing.query()?.velocity === 1) startTracking();
		else stopTracking();
	});

	$effect(() => () => {
		if (animationFrame !== undefined) cancelAnimationFrame(animationFrame);
	});
</script>

<media-player
	use:listenForPlayerEvents
	class={`relative block overflow-hidden rounded-md bg-black ${className}`}
	src={{ src: videoUrl, type: "video/mp4" }}
	title={title ?? undefined}
	playsInline
	crossOrigin="anonymous"
	load="eager"
	preload="auto"
	keyDisabled={Boolean(timing) && !canControl}
	keyShortcuts={{ toggleMuted: { keys: "m", onKeyDown: playbackSync.handleMuteRequest } }}
	aria-label={title ? `Karaoke video: ${title}` : "Karaoke video"}
>
	<media-provider class="player-provider block aspect-video w-full bg-black">
		{#if publicCaptionsUrl}
			<track
				default={availableLyrics.length === 0}
				kind="captions"
				src={publicCaptionsUrl}
				label="Lyrics"
			/>
		{/if}
	</media-provider>

	{#if canControl}
		<media-gesture
			class="player-gesture absolute inset-0 z-10 block cursor-pointer"
			event="pointerup"
			action="toggle:paused"
		></media-gesture>
	{/if}
	{#if canControl || hasSettings}
		<media-gesture
			class="player-gesture absolute inset-0 z-10 block"
			event="pointerup"
			action="toggle:controls"
		></media-gesture>
	{/if}

	{#snippet settings()}
		<PlayerSettings
			{canControl}
			controlsReady={!timing || timing.readyState === "open"}
			{onTranspose}
			{transposeSemitones}
			appliedSemitones={playbackSync.appliedSemitones}
			transposeDisabled={transposePending || !playbackSync.transposeReady}
			transposeError={transposeError ?? playbackSync.transposeError}
			{lyrics}
			selectedLyricsId={sharedSelectedLyricsId}
			lyricsOffsetMs={sharedLyricsOffsetMs}
			{onLyricsChange}
			currentKey={settingsKey ?? src}
			portalTarget={fullscreen ? document.fullscreenElement ?? undefined : undefined}
			onOpenChange={(open) => {
				if (open) playerElement?.controls.pause();
				else playerElement?.controls.resume();
			}}
		/>
	{/snippet}

	<KaraokeVideoControls
		{timing}
		{canControl}
		{fullscreen}
		{onToggleFullscreen}
		settings={hasSettings ? settings : undefined}
		onSkip={onSkip ? playbackSync.handleSkipRequest : undefined}
	/>

	{#if onTranspose && (transposeError || playbackSync.transposeError)}
		<p class="absolute inset-x-3 top-12 z-30 rounded bg-zinc-950/90 p-2 text-xs text-red-300" role="alert">
			{transposeError ?? playbackSync.transposeError}
		</p>
	{/if}
	{#if onTranspose && appliedSemitones !== 0}
		<span class={`absolute top-3 z-20 rounded bg-zinc-950/90 px-2 py-1 text-xs text-white ${fullscreen ? "left-3" : "right-3"}`} title="Song transposition in semitones">
			{transpositionLabel}
		</span>
	{/if}

	{#if playbackSync.needsUserGesture}
		<div
			class="absolute inset-0 z-40 flex items-center justify-center bg-black/65 p-6 text-center"
		>
			<div class="flex max-w-sm flex-col items-center gap-3">
				<div>
					<p class="text-lg font-semibold text-white">
						Ready to join the party?
					</p>
				</div>
				<Button size="lg" onclick={() => void playbackSync.resume()}>
					<RefreshCw /> Sync video
				</Button>
				{#if playbackSync.error}
					<p class="text-xs text-red-300" role="alert">{playbackSync.error}</p>
				{/if}
			</div>
		</div>
	{/if}

	<ChatOverlay messages={overlayMessages} />

	<KaraokeLyricsOverlay
		{overlay}
		{adjustedTime}
		wordTiming={lyricsState?.wordTiming ?? false}
	/>
</media-player>

<style>
	.player-provider :global(video) {
		width: 100%;
		height: 100%;
		object-fit: contain;
	}

	@media (pointer: coarse) {
		.player-gesture[action="toggle:paused"] {
			display: none;
		}
	}

	@media not (pointer: coarse) {
		.player-gesture[action="toggle:controls"] {
			display: none;
		}
	}

</style>
