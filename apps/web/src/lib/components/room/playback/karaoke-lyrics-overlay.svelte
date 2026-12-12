<script lang="ts">
	import { fade } from "svelte/transition";
	import type { KaraokeOverlayState } from "#lib/karaoke.js";
	import KaraokeLyricLine from "./karaoke-lyric-line.svelte";

	let {
		overlay,
		adjustedTime,
		wordTiming,
	}: {
		overlay: KaraokeOverlayState;
		adjustedTime: number;
		wordTiming: boolean;
	} = $props();

	function motionDuration(ms: number) {
		if (
			typeof window !== "undefined" &&
			window.matchMedia("(prefers-reduced-motion: reduce)").matches
		) {
			return 0;
		}
		return ms;
	}
</script>

{#if overlay.status !== "hidden"}
	<div
		class="pointer-events-none absolute inset-0 flex flex-col justify-end bg-linear-to-t from-black/80 via-black/25 to-transparent px-4 pb-12 text-center sm:px-8 sm:pb-14"
		aria-hidden="true"
		data-karaoke-overlay-state={overlay.status}
		transition:fade={{ duration: motionDuration(220) }}
	>
		{#if overlay.status === "countdown"}
			<div
				class="mb-2 flex items-center justify-center gap-2 sm:mb-3 sm:gap-2.5"
				data-karaoke-countdown
				transition:fade={{ duration: motionDuration(150) }}
			>
				{#each { length: overlay.countdown.steps } as _, index (index)}
					{@const isLit = index < overlay.countdown.activeSteps}
					{@const isCurrentBeat = index === overlay.countdown.activeSteps - 1}
					<span
						class="size-2.5 rounded-full transition-[transform,background-color,box-shadow] duration-200 sm:size-3.5 {isCurrentBeat
							? 'scale-115 bg-[oklch(0.83_0.18_85)] shadow-[0_0_12px_oklch(0.83_0.18_85_/_80%)]'
							: isLit
								? 'bg-[oklch(0.83_0.18_85_/_85%)] shadow-[0_0_6px_oklch(0.83_0.18_85_/_40%)]'
								: 'scale-80 bg-white/25'}"
						data-countdown-step={isCurrentBeat
							? "current"
							: isLit
								? "remaining"
								: "elapsed"}
					></span>
				{/each}
			</div>
		{/if}
		<KaraokeLyricLine
			cue={overlay.primaryCue}
			currentTime={adjustedTime}
			{wordTiming}
			wordProgress={true}
			active={overlay.status === "active"}
			class="text-[clamp(1.125rem,3.4vw,2rem)] font-extrabold leading-[1.2] tracking-[-0.025em] text-white/72 [text-wrap:balance] [filter:drop-shadow(0_1px_2px_rgb(0_0_0_/_90%))] [&[data-lyric-line=current][data-lyric-timing=line]]:text-[oklch(0.83_0.18_85)] [&>span]:inline-block [&>span]:me-[0.28em] [&>span:last-child]:me-0 [&[data-lyric-timing=word]>span[data-lyric-word]]:text-transparent [&[data-lyric-timing=word]>span[data-lyric-word]]:bg-[linear-gradient(90deg,oklch(0.83_0.18_85)_0%,oklch(0.83_0.18_85)_var(--karaoke-progress),rgb(255_255_255_/_72%)_var(--karaoke-progress),rgb(255_255_255_/_72%)_100%)] [&[data-lyric-timing=word]>span[data-lyric-word]]:bg-clip-text [&[data-lyric-timing=word]>span[data-lyric-word]]:[-webkit-background-clip:text]"
		/>
		{#if overlay.secondaryCue}
			<p
				class="mt-1 text-sm font-semibold text-white/55 drop-shadow-md sm:mt-2 sm:text-xl"
			>
				{overlay.secondaryCue.words.map((word) => word.text).join(" ")}
			</p>
		{/if}
	</div>
{/if}
