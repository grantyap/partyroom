<script lang="ts">
	import { Button } from "#lib/components/ui/button/index.js";
	import * as Dialog from "#lib/components/ui/dialog/index.js";
	import { Input } from "#lib/components/ui/input/index.js";
	import { Spinner } from "#lib/components/ui/spinner/index.js";
	import { Check, Plus, Search } from "@lucide/svelte";
	import { api } from "@partyroom/backend/convex/_generated/api.js";
	import { formatRoomError } from "@partyroom/backend/convex/roomErrors";
	import { useAction } from "convex-svelte";
	import { usePlayback } from "../context.svelte";

	const playback = usePlayback();
	const search = useAction(api.media.youtube.search);
	const requestMedia = useAction(api.media.actions.requestMedia);

	let query = $state("");
	let results = $state<ReturnType<typeof search> | null>(null);
	let adding = $state<string | null>(null);
	let added = $state<string[]>([]);
	let error = $state<string | null>(null);

	function clearResults() {
		results = null;
		error = null;
	}

	function runSearch(event: Event) {
		event.preventDefault();
		if (!query.trim() || adding) return;
		results = search({ roomId: playback.roomId, query: query.trim() });
	}

	async function add(videoId: string) {
		if (adding || added.includes(videoId)) return;
		adding = videoId;
		error = null;
		try {
			await requestMedia({
				roomId: playback.roomId,
				url: `https://www.youtube.com/watch?v=${videoId}`,
			});
			added.push(videoId);
		} catch (cause) {
			error = formatRoomError(cause, "Unable to add song");
		} finally {
			adding = null;
		}
	}
</script>

<Dialog.Title class="py-2 pr-10 text-lg">Search YouTube</Dialog.Title>
<Dialog.Description class="sr-only">Find videos by song or artist and add them to the queue.</Dialog.Description>
<form class="flex gap-2" onsubmit={runSearch}>
	<Input
		type="search"
		aria-label="Song or artist"
		placeholder="Song or artist"
		maxlength={200}
		bind:value={query}
		oninput={clearResults}
		disabled={!!adding}
	/>
	<Button type="submit" disabled={!query.trim() || !!adding || !!results}>
		<Search aria-hidden="true" />
		Search
	</Button>
</form>
{#if error}
	<p class="text-sm text-destructive" role="alert">{error}</p>
{/if}
{#if results}
	{#await results}
		<p class="flex items-center justify-center gap-2 py-6 text-muted-foreground" role="status">
			<Spinner aria-hidden="true" /> Searching YouTube…
		</p>
	{:then videos}
		{#if videos.length}
			<ul class="-mx-2 min-h-0 overflow-y-auto overscroll-contain p-1" aria-label="YouTube results">
				{#each videos as video (video.videoId)}
					{@const queued = added.includes(video.videoId)}
					<li>
						<button
							type="button"
							class="flex w-full items-center gap-3 rounded-xl p-2 text-left hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default disabled:hover:bg-transparent"
							aria-label={queued
								? `Added ${video.title} by ${video.channel}`
								: `Add ${video.title} by ${video.channel} to queue`}
							disabled={!!adding || queued}
							onclick={() => add(video.videoId)}
						>
							<span class="relative aspect-video w-24 shrink-0 overflow-hidden rounded-lg bg-muted sm:w-32">
								<img
									src={`https://i.ytimg.com/vi/${video.videoId}/mqdefault.jpg`}
									alt=""
									onerror={(event) => event.currentTarget.setAttribute("hidden", "")}
									loading="lazy"
									referrerpolicy="no-referrer"
									class="size-full object-cover"
								/>
								<span class="absolute right-1 bottom-1 rounded bg-black/80 px-1 text-[0.65rem] text-white tabular-nums">{video.duration}</span>
							</span>
							<span class="min-w-0 flex-1">
								<span class="line-clamp-2 font-medium wrap-anywhere">{video.title}</span>
								<span class="mt-1 block truncate text-xs text-muted-foreground">{video.channel}</span>
							</span>
							<span class="flex items-center gap-1 text-xs font-medium text-primary" aria-live="polite">
								{#if adding === video.videoId}
									<Spinner aria-label="Adding" />
								{:else if queued}
									<Check class="size-4" aria-hidden="true" /> Added
								{:else}
									<Plus class="size-4" aria-hidden="true" /> Add
								{/if}
							</span>
						</button>
					</li>
				{/each}
			</ul>
		{:else}
			<p role="status" class="py-6 text-center text-muted-foreground">No videos found. Try another song or artist.</p>
		{/if}
	{:catch cause}
		<p role="alert" class="text-sm text-destructive">{formatRoomError(cause, "Unable to search YouTube")}</p>
		<Button variant="outline" onclick={runSearch}>Try again</Button>
	{/await}
{/if}
