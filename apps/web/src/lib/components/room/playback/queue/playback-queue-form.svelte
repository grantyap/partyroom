<!--
@component
Displays the form for adding a song to the queue.

Use this inside `Playback.Root` when you want to place the add-song form in a
custom queue layout. It renders nothing when the current user cannot add songs.

@see `Playback.Queue` for the complete default queue.
@see `Playback.QueueList` for the sortable list.

@example
```svelte
<Playback.QueueForm class="border-b p-3" />
```
-->
<script lang="ts">
	import { Button } from "#lib/components/ui/button/index.js";
	import { Input } from "#lib/components/ui/input/index.js";
	import { Spinner } from "#lib/components/ui/spinner/index.js";
	import { cn } from "#lib/utils.js";
	import { Link, Plus, Search } from "@lucide/svelte";
	import { api } from "@partyroom/backend/convex/_generated/api.js";
	import { formatRoomError } from "@partyroom/backend/convex/roomErrors";
	import { Combobox } from "bits-ui";
	import { useAction } from "convex-svelte";
	import type { HTMLAttributes } from "svelte/elements";
	import { usePlayback } from "../context.svelte";
	import { mediaLink } from "./queue-input";

	let { class: className, ...restProps }: HTMLAttributes<HTMLDivElement> = $props();

	const playback = usePlayback();
	const requestMedia = useAction(api.media.actions.requestMedia);
	const search = useAction(api.media.youtube.search);
	const listId = $props.id();
	type Videos = Awaited<ReturnType<typeof search>>;

	let input = $state("");
	let selected = $state("");
	let showResults = $state(false);
	let videos = $state<Videos | null>(null);
	let error = $state<string | null>(null);
	let adding = $state(false);
	const link = $derived(mediaLink(input));
	const query = $derived(link || adding ? "" : input.trim());
	const open = $derived(showResults && !!query && videos !== null);

	$effect(() => {
		const term = query;
		videos = null;
		if (!showResults || !term) return;
		if (term.length > 200) {
			error = "Search with 200 characters or fewer.";
			return;
		}

		error = null;
		// Ignore a late response after the user edits the query, pastes a URL or dismisses the list.
		let cancelled = false;
		const timer = setTimeout(async () => {
			try {
				const matches = await search({ roomId: playback.roomId, query: term });
				if (!cancelled) videos = matches;
			} catch (cause) {
				if (!cancelled) {
					showResults = false;
					error = formatRoomError(cause, "Unable to search YouTube");
				}
			}
		}, 350);
		return () => {
			cancelled = true;
			clearTimeout(timer);
		};
	});

	function onInput(event: Event & { currentTarget: HTMLInputElement }) {
		input = event.currentTarget.value;
		error = null;
		showResults = true;
	}

	function selectVideo(videoId: string) {
		const video = videos?.find((item) => item.videoId === videoId);
		if (video) void addSong(`https://www.youtube.com/watch?v=${video.videoId}`, video.title);
	}

	async function addSong(url: string, searchTitle?: string) {
		if (adding) return;
		adding = true;
		showResults = false;
		error = null;
		const previous = input;
		if (searchTitle) input = searchTitle;
		try {
			await requestMedia({ roomId: playback.roomId, url, searchTitle });
			input = "";
		} catch (cause) {
			input = previous;
			error = formatRoomError(cause, "Unable to add song");
		} finally {
			selected = "";
			adding = false;
		}
	}

	function submit(event: SubmitEvent) {
		event.preventDefault();
		if (link) void addSong(link);
		else if (query) showResults = true;
	}
</script>

{#if playback.playback?.permissions.addToQueue}
	<div data-slot="playback-queue-form" class={cn(className)} {...restProps}>
		<form class="flex gap-2" onsubmit={submit}>
			<Combobox.Root
				type="single"
				inputValue={input}
				bind:value={selected}
				onValueChange={selectVideo}
				bind:open={() => open, (value) => (showResults = value)}
				disabled={adding}
			>
				<div class="relative min-w-0 flex-1">
					<span class="pointer-events-none absolute inset-y-0 left-3 flex items-center text-muted-foreground">
						{#if adding || (showResults && query && !videos && !error)}
							<Spinner aria-label={adding ? "Adding song" : "Searching YouTube"} />
						{:else if link}
							<Link class="size-4" aria-hidden="true" />
						{:else}
							<Search class="size-4" aria-hidden="true" />
						{/if}
					</span>
					<Combobox.Input
						aria-label="Search YouTube or paste a video URL"
						aria-controls={open ? listId : undefined}
						placeholder="Search YouTube or paste a link"
						autocomplete="off"
						oninput={onInput}
						onclick={() => (showResults = true)}
						onblur={() => {
							if (!open) showResults = false;
						}}
						onkeydown={(event) => {
							if (event.key === "Escape") showResults = false;
						}}
					>
						{#snippet child({ props })}
							<Input {...props} class="pl-9" />
						{/snippet}
					</Combobox.Input>
				</div>
				<Combobox.Portal>
					<Combobox.Content
						id={listId}
						side="top"
						align="start"
						sideOffset={8}
						collisionPadding={8}
						aria-label="YouTube results"
						class="z-50 max-h-[min(55dvh,var(--bits-combobox-content-available-height))] w-(--bits-combobox-anchor-width) overflow-hidden rounded-xl border bg-popover text-popover-foreground shadow-lg"
					>
						<Combobox.Viewport class="min-h-0 overflow-y-auto overscroll-contain p-1">
							{#each videos ?? [] as video (video.videoId)}
								<Combobox.Item
									value={video.videoId}
									label={video.title}
									aria-label={`Add ${video.title} by ${video.channel} to queue`}
									class="flex cursor-pointer items-center gap-2.5 rounded-lg p-2 data-highlighted:bg-muted"
								>
									<span class="relative aspect-video w-20 shrink-0 overflow-hidden rounded-md bg-muted">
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
										<span class="line-clamp-2 text-sm font-medium wrap-anywhere">{video.title}</span>
										<span class="mt-0.5 block truncate text-xs text-muted-foreground">{video.channel}</span>
									</span>
									<Plus class="size-4 shrink-0 text-primary" aria-hidden="true" />
								</Combobox.Item>
							{:else}
								<p role="status" class="p-3 text-sm text-muted-foreground">No videos found. Try another song or artist.</p>
							{/each}
						</Combobox.Viewport>
					</Combobox.Content>
				</Combobox.Portal>
			</Combobox.Root>
			{#if link}
				<Button type="submit" disabled={adding} aria-label="Add song">
					<Plus aria-hidden="true" />
					{adding ? "Adding…" : "Add song"}
				</Button>
			{/if}
		</form>
		{#if error}
			<p class="mt-2 text-xs text-destructive" role="alert">{error}</p>
		{/if}
	</div>
{/if}
