<script lang="ts">
	import { usePlayback } from "#lib/components/room/playback/context.svelte.js";
	import PlaybackLyrics from "#lib/components/room/playback/playback-lyrics.svelte";
	import KaraokeLyricLine from "#lib/components/room/playback/karaoke-lyric-line.svelte";
	import * as RoomTabs from "#lib/components/room/tabs/index.js";
	import { ScrollFollow } from "#lib/components/scroll-follow.svelte.js";
	import { Button } from "#lib/components/ui/button/index.js";
	import { Progress } from "#lib/components/ui/progress/index.js";
	import { LoaderCircle, RefreshCw, Timer } from "@lucide/svelte";
	import {
		getLyricsAlignmentProgress,
		getLyricsGenerationProgress,
	} from "./lyrics-progress";

	let { active = true }: { active?: boolean } = $props();

	const playbackContext = usePlayback();
	const lyrics = playbackContext.lyrics;

	let lyricsList = $state<HTMLDivElement | null>(null);
	let lyricLines = $state<Array<HTMLDivElement | null>>([]);
	let lastActiveCueIndex = -1;
	let wasActive = false;
	let trackId = "";
	let currentTime = $state(Date.now());

	const generationProgress = $derived(
		getLyricsGenerationProgress(
			playbackContext.currentMedia?.enrichmentState,
			playbackContext.currentMedia?.steps ?? [],
			currentTime,
		),
	);
	const alignmentProgress = $derived(
		getLyricsAlignmentProgress(
			playbackContext.currentMedia?.enrichmentState,
			playbackContext.currentMedia?.steps ?? [],
		),
	);
	const isTrackingProgress = $derived(
		active && !lyrics.selectedLyrics && generationProgress !== null,
	);

	$effect(() => {
		if (!isTrackingProgress) return;
		currentTime = Date.now();
		const timer = window.setInterval(() => {
			currentTime = Date.now();
		}, 1_000);
		return () => window.clearInterval(timer);
	});

	function getCurrentLineScrollTop() {
		const line =
			lyrics.activeCueIndex >= 0
				? lyricLines[lyrics.activeCueIndex]
				: undefined;
		if (!lyricsList || !line) return null;

		const maxScrollTop = Math.max(
			0,
			lyricsList.scrollHeight - lyricsList.clientHeight,
		);
		const lineTop =
			line.getBoundingClientRect().top -
			lyricsList.getBoundingClientRect().top +
			lyricsList.scrollTop;
		const target = Math.max(
			0,
			Math.min(
				maxScrollTop,
				lineTop - (lyricsList.clientHeight - line.offsetHeight) / 2,
			),
		);
		return target;
	}

	const scrollFollow = new ScrollFollow({
		getViewport: () => lyricsList,
		getTargetScrollTop: getCurrentLineScrollTop,
		canFollow: () => active && lyrics.cues.length > 0,
	});

	$effect(() => {
		const nextTrackId = `${playbackContext.currentMedia?._id ?? ""}:${lyrics.selectedLyrics?.id ?? ""}`;
		if (nextTrackId === trackId) return;
		trackId = nextTrackId;
		lastActiveCueIndex = -1;
		wasActive = false;
		scrollFollow.reset();
	});

	$effect(() => {
		const activeCueIndex = lyrics.activeCueIndex;
		lyrics.cues.length;
		if (!active) {
			wasActive = false;
			return;
		}
		if (activeCueIndex < 0) return;

		const shouldScroll = !wasActive || activeCueIndex !== lastActiveCueIndex;
		wasActive = true;
		lastActiveCueIndex = activeCueIndex;
		if (!shouldScroll || !scrollFollow.isFollowing) return;

		void scrollFollow.follow();
	});
</script>

<section class="flex h-full min-h-0 flex-col" data-slot="room-lyrics">
	{#if playbackContext.currentMedia?.lyrics.length}
		<div class="flex shrink-0 items-center justify-between gap-3 border-b px-4 py-1.5">
			<PlaybackLyrics />
			{#if alignmentProgress}
				<span
					class="flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground"
					role="status"
					title={alignmentProgress.detail}
				>
					<LoaderCircle
						class="size-3 shrink-0 animate-spin text-primary"
						aria-hidden="true"
					/>
					<span class="tabular-nums">
						{#if alignmentProgress.state === "running"}
							Syncing words… {alignmentProgress.progress}%
						{:else}
							{alignmentProgress.label}
						{/if}
					</span>
				</span>
			{/if}
		</div>
	{/if}
	<div class="relative min-h-0 flex-1">
		<RoomTabs.ScrollArea
			bind:ref={lyricsList}
			class="h-full"
			tabindex={0}
			aria-label="Lyrics"
			onscroll={scrollFollow.onScroll}
			onwheel={scrollFollow.onUserScroll}
			ontouchstart={scrollFollow.cancelAutoScroll}
			ontouchmove={scrollFollow.onUserScroll}
			onpointerdown={scrollFollow.cancelAutoScroll}
			onkeydown={scrollFollow.onKeydown}
		>
			{#if lyrics.isLoading && lyrics.cues.length === 0}
				<div
					class="flex h-full items-center justify-center p-6 text-sm text-muted-foreground"
				>
					Loading lyrics…
				</div>
			{:else if lyrics.error && lyrics.cues.length === 0}
				<div
					class="flex h-full items-center justify-center p-6 text-center text-sm text-destructive"
					role="alert"
				>
					{lyrics.error}
				</div>
			{:else if !lyrics.selectedLyrics}
				{#if generationProgress}
					<div class="flex h-full items-center justify-center p-6">
						<div
							class="w-full max-w-xs space-y-3 rounded-xl border bg-muted/20 p-4 text-left"
							role="status"
						>
							<div class="flex items-center justify-between gap-2 text-sm">
								<span class="flex min-w-0 items-center gap-2 font-medium text-foreground">
									<LoaderCircle
										class="size-4 shrink-0 animate-spin text-primary"
										aria-hidden="true"
									/>
									<span class="truncate">{generationProgress.heading}</span>
								</span>
								{#if generationProgress.elapsed}
									<span
										class="flex shrink-0 items-center gap-1 text-xs tabular-nums text-muted-foreground"
									>
										<Timer class="size-3" aria-hidden="true" />
										{generationProgress.elapsed}
									</span>
								{:else if generationProgress.statusLabel}
									<span class="shrink-0 text-xs text-muted-foreground">
										{generationProgress.statusLabel}
									</span>
								{/if}
							</div>

							{#if generationProgress.progress !== null}
								<div class="flex items-center gap-2">
									<Progress
										value={generationProgress.progress}
										aria-label={`${generationProgress.heading} ${generationProgress.progress}%`}
										class="h-2 flex-1"
									/>
									<output
										class="w-9 text-end text-xs tabular-nums text-muted-foreground"
									>
										{generationProgress.progress}%
									</output>
								</div>
							{/if}

							<p
								class="truncate text-xs text-muted-foreground"
								title={generationProgress.detail}
							>
								{generationProgress.detail}
							</p>
						</div>
					</div>
				{:else}
					<div
						class="flex h-full items-center justify-center p-6 text-center text-sm text-muted-foreground"
					>
						{playbackContext.playback?.current ? "No synced lyrics available." : "Lyrics will appear here when a song starts."}
					</div>
				{/if}
			{:else if lyrics.cues.length === 0}
				<div
					class="flex h-full items-center justify-center p-6 text-center text-sm text-muted-foreground"
				>
					No readable lyrics available.
				</div>
			{:else}
				<div class="space-y-6 px-5 py-6">
					{#each lyrics.cues as cue, index (`${lyrics.selectedLyrics?.id}:${cue.start}:${index}`)}
						{@const isActive = lyrics.activeCueIndex === index}
						<div
							bind:this={lyricLines[index]}
							class="transition-colors text-muted-foreground data-[active=true]:text-foreground"
							data-active={isActive ? "true" : undefined}
						>
							<KaraokeLyricLine
								{cue}
								currentTime={isActive ? lyrics.adjustedTime : -1}
								wordTiming={lyrics.wordTiming}
								active={isActive}
								class="wrap-anywhere text-left text-lg font-semibold leading-relaxed tracking-tight [&>span]:inline-block [&>span]:max-w-full [&[data-lyric-line=current][data-lyric-timing=line]]:text-primary [&_[data-lyric-word=complete]]:text-primary [&_[data-lyric-word=current]]:text-primary [&>span]:me-[0.28em] [&>span:last-child]:me-0"
							/>
						</div>
					{/each}
				</div>
			{/if}
		</RoomTabs.ScrollArea>

		{#if !scrollFollow.isFollowing && lyrics.cues.length > 0}
			<Button
				variant="secondary"
				size="sm"
				class="absolute bottom-3 left-1/2 -translate-x-1/2 shadow-md"
				onclick={() => void scrollFollow.sync()}
			>
				<RefreshCw />
				Sync
			</Button>
		{/if}
	</div>
</section>
