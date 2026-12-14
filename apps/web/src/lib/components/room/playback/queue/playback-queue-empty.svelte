<!--
@component
Displays an empty state when the playback queue has no songs.

Use the default message or add a `children` snippet to provide your own empty
state. It renders nothing while the queue contains a song.

@see `Playback.QueueList` for the sortable queue list.

@example
```svelte
<Playback.QueueEmpty>
  <li>Choose the first song.</li>
</Playback.QueueEmpty>
```
-->
<script lang="ts">
	import { ListMusic } from "@lucide/svelte";
	import { cn } from "#lib/utils.js";
	import type { Snippet } from "svelte";
	import type { HTMLAttributes } from "svelte/elements";
	import { usePlayback } from "../context.svelte";

	let {
		children,
		class: className,
		...restProps
	}: HTMLAttributes<HTMLLIElement> & {
		children?: Snippet;
	} = $props();

	const playbackContext = usePlayback();
</script>

{#if playbackContext.playback && playbackContext.playback.queue.length === 0}
	{#if children}
		{@render children()}
	{:else}
		<li
			data-slot="playback-queue-empty"
			class={cn("flex min-h-24 flex-col items-center justify-center px-3 py-2 text-center text-sm text-muted-foreground", className)}
			{...restProps}
		>
			<ListMusic class="mb-3 size-8 text-primary [@media(height<700px)]:hidden" strokeWidth={1.5} />
			<p class="font-heading text-xl font-bold tracking-tight text-foreground">Queue is empty</p>
			<p class="mt-1 max-w-60 text-sm leading-relaxed [@media(height<700px)]:text-xs">{playbackContext.playback?.permissions.addToQueue ? "Search for a song or paste a YouTube link below." : "The next songs will appear here."}</p>
		</li>
	{/if}
{/if}
