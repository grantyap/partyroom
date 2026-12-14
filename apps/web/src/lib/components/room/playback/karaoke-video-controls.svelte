<script lang="ts">
	import { buttonVariants } from "#lib/components/ui/button/index.js";
	import type { OnlineTimingObject } from "#lib/timing/index.js";
	import { cn } from "#lib/utils.js";
	import { Maximize, Minimize, Pause, Play, SkipForward } from "@lucide/svelte";
	import type { Snippet } from "svelte";

	let {
		timing,
		canControl,
		onSkip,
		fullscreen = false,
		onToggleFullscreen,
		settings,
	}: {
		timing?: OnlineTimingObject;
		canControl: boolean;
		onSkip?: () => void;
		fullscreen?: boolean;
		onToggleFullscreen?: () => void;
		settings?: Snippet;
	} = $props();

	const controlsReady = $derived(!timing || timing.readyState === "open");
</script>

{#if canControl || settings}
	<media-controls
		class="invisible pointer-events-none absolute inset-0 z-30 block opacity-0 transition-[opacity,visibility] duration-200 data-[visible]:visible data-[visible]:opacity-100"
		hideDelay={3000}
	>
		<media-controls-group class="absolute inset-x-0 bottom-0 block">
			<div class="flex items-center gap-1 bg-zinc-950/95 px-2 py-2 text-white sm:gap-2 sm:px-3">
				{#if canControl}
					<media-play-button
						class={cn(
							buttonVariants({ variant: "ghost", size: "icon" }),
							"group text-white hover:bg-white/15 hover:text-white",
						)}
						disabled={!controlsReady}
					>
						<Play
							class="hidden group-data-[ended]:block group-data-[paused]:block"
						/>
						<Pause
							class="group-data-[ended]:hidden group-data-[paused]:hidden"
						/>
					</media-play-button>

					{#if onSkip}
						<button
							type="button"
							class={cn(
								buttonVariants({ variant: "ghost", size: "icon" }),
								"text-white hover:bg-white/15 hover:text-white",
							)}
							disabled={!controlsReady}
							onclick={onSkip}
							aria-label="Skip to next song"
							title="Skip to next song"
						>
							<SkipForward />
						</button>
					{/if}
				{/if}

				<media-time
					type="current"
					class="w-8 shrink-0 text-right text-xs tabular-nums sm:w-10"
				></media-time>

				<media-time-slider
					class="group relative flex h-5 min-w-0 flex-1 cursor-pointer touch-none items-center outline-none data-[focus]:ring-3 data-[focus]:ring-ring/30"
					disabled={!controlsReady || !canControl}
					pauseWhileDragging={false}
				>
					<div
						class="relative h-1.5 w-full overflow-hidden rounded-full bg-white/25"
					>
						<div
							class="absolute inset-y-0 left-0 bg-white/20"
							style="width: var(--slider-progress)"
						></div>
						<div
							class="absolute inset-y-0 left-0 bg-[#d2a1ff]"
							style="width: var(--slider-fill)"
						></div>
					</div>
					<div
						class="absolute size-3 rounded-full border border-[#d2a1ff] bg-white shadow-sm transition-transform group-data-[active]:scale-125"
						style="left: var(--slider-fill); transform: translateX(-50%)"
					></div>
				</media-time-slider>

				<media-time
					type="duration"
					class="hidden w-10 shrink-0 text-xs tabular-nums sm:block"
				></media-time>
				{@render settings?.()}
				{#if onToggleFullscreen}
					<button
						type="button"
						class={cn(
							buttonVariants({ variant: "ghost", size: "icon" }),
							"shrink-0 text-white hover:bg-white/15 hover:text-white",
						)}
						onclick={onToggleFullscreen}
						aria-label={fullscreen ? "Exit fullscreen" : "Enter fullscreen"}
						title={fullscreen ? "Exit fullscreen" : "Enter fullscreen"}
					>
						{#if fullscreen}
							<Minimize />
						{:else}
							<Maximize />
						{/if}
					</button>
				{/if}
			</div>
		</media-controls-group>
	</media-controls>
{/if}
