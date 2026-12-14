<!--
@component
Displays the complete default queue using data from `Playback.Root`.

Use this when the standard add form and sortable list are enough. For a custom
layout, compose `Playback.QueueForm`, `Playback.QueueList`,
`Playback.QueueItem`, and `Playback.QueueEmpty` instead.

@see `Playback.QueueForm` for the add-song form.
@see `Playback.QueueList` for the sortable list.

@example
```svelte
<Playback.Root {roomId}>
  <Playback.Queue />
</Playback.Root>
```
-->
<script lang="ts">
	import * as RoomTabs from "#lib/components/room/tabs/index.js";
	import { usePlayback } from "../context.svelte";
	import QueueForm from "./playback-queue-form.svelte";
	import QueueList from "./playback-queue-list.svelte";

	const playbackContext = usePlayback();
</script>

<div class="flex h-full min-h-0 flex-col" data-slot="playback-queue">
	<div class="flex shrink-0 items-center justify-between px-4 pt-4 pb-2 [@media(height<700px)]:pt-2">
		<h2 class="text-sm font-semibold">Up next</h2>
		<p class="text-xs text-muted-foreground">Ready songs first</p>
	</div>
	<RoomTabs.ScrollArea><QueueList /></RoomTabs.ScrollArea>
	{#if playbackContext.playback?.permissions.addToQueue}
		<RoomTabs.Footer class="border-t bg-card p-3 sm:p-4">
			<QueueForm />
		</RoomTabs.Footer>
	{:else}
		<RoomTabs.Footer class="border-t px-4 py-3 text-xs text-muted-foreground">
			The host is choosing the music for this room.
		</RoomTabs.Footer>
	{/if}
</div>
