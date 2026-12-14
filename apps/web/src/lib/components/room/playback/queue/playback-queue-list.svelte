<!--
@component
Provides drag-and-drop behavior and displays the current playback queue.

Use the default sortable list or add a `children` snippet to control the list
markup. Custom queue items should use `Playback.QueueItem` so reordering keeps
working.

@see `Playback.QueueItem` for one sortable item.
@see `Playback.QueueEmpty` for the empty state.

@example
```svelte
<Playback.QueueList>
  {#snippet children({ items })}
    <ol>
      {#each items as item, index (item._id)}
        <Playback.QueueItem {item} {index} />
      {/each}
      <Playback.QueueEmpty><li>No songs yet.</li></Playback.QueueEmpty>
    </ol>
  {/snippet}
</Playback.QueueList>
```
-->
<script lang="ts" module>
	import type { Playback } from "../../types";

	export type QueueListRenderProps = {
		items: Playback["queue"];
		error: string | null;
	};
</script>

<script lang="ts">
	import { cn } from "#lib/utils.js";
	import { DragDropProvider, type DragDropEvents } from "@dnd-kit-svelte/svelte";
	import { isSortable } from "@dnd-kit-svelte/svelte/sortable";
	import { api } from "@partyroom/backend/convex/_generated/api.js";
	import { formatRoomError } from "@partyroom/backend/convex/roomErrors";
	import { useMutation } from "convex-svelte";
	import type { Snippet } from "svelte";
	import type { HTMLAttributes } from "svelte/elements";
	import { usePlayback } from "../context.svelte";
	import { setQueueListErrorReporter } from "./context";
	import QueueEmpty from "./playback-queue-empty.svelte";
	import QueueItem from "./playback-queue-item.svelte";
	import { moveQueueItem, resolveBeforeItemKey } from "./reorder";

	let {
		children,
		class: className,
		...restProps
	}: HTMLAttributes<HTMLUListElement> & {
		children?: Snippet<[QueueListRenderProps]>;
	} = $props();

	const playbackContext = usePlayback();
	const reorder = useMutation(api.playback.reorder);
	let error = $state<string | null>(null);
	let dragSnapshot = $state<Playback["queue"] | null>(null);
	setQueueListErrorReporter((message) => {
		error = message;
	});
	const displayedQueue = $derived(
		dragSnapshot ?? playbackContext.playback?.queue ?? [],
	);

	function handleDragStart() {
		dragSnapshot = [...(playbackContext.playback?.queue ?? [])];
	}

	async function handleDragEnd(
		event: Parameters<DragDropEvents["dragend"]>[0],
	) {
		const snapshot = dragSnapshot;
		dragSnapshot = null;
		if (event.canceled || !isSortable(event.operation.source)) return;

		const queue = playbackContext.playback?.queue ?? [];
		const moving = String(event.operation.source.id);
		const targetIndex = event.operation.source.sortable.index;
		const initialIndex = event.operation.source.sortable.initialIndex;
		if (targetIndex === initialIndex) return;

		const beforeItemKey = resolveBeforeItemKey(
			(snapshot ?? queue).map(({ _id }) => _id),
			queue.map(({ _id }) => _id),
			moving,
			targetIndex,
		);
		if (beforeItemKey === undefined) return;
		if (!moveQueueItem(queue, moving, beforeItemKey)) return;

		error = null;
		try {
			await reorder(
				{
					roomId: playbackContext.roomId,
					queueItemKey: moving,
					beforeItemKey,
				},
				{
					optimisticUpdate: (store, args) => {
						const current = store.getQuery(api.playback.get, {
							roomId: args.roomId,
						});
						if (!current) return;
						const nextQueue = moveQueueItem(
							current.queue,
							args.queueItemKey,
							args.beforeItemKey,
						);
						if (!nextQueue) return;
						store.setQuery(
							api.playback.get,
							{ roomId: args.roomId },
							{
								...current,
								playback: {
									...current.playback,
									queueRevision: current.playback.queueRevision + 1,
								},
								queue: nextQueue,
							},
						);
					},
				},
			);
		} catch (cause) {
			error = formatRoomError(cause, "Unable to reorder queue");
		}
	}
</script>

<DragDropProvider
	onDragStart={handleDragStart}
	onDragEnd={(event) => void handleDragEnd(event)}
>
	{#if children}
		{@render children({
			items: displayedQueue,
			error,
		})}
	{:else}
		{#if error}
			<p class="px-3 pt-3 text-xs text-destructive" role="alert">{error}</p>
		{/if}
		<ul
			data-slot="playback-queue-list"
			class={cn("min-h-full divide-y divide-border/60 px-2 pb-2", displayedQueue.length === 0 && "grid items-center", className)}
			{...restProps}
		>
			{#each displayedQueue as item, index (item._id)}
				<QueueItem {item} {index} />
			{/each}
			<QueueEmpty />
		</ul>
	{/if}
</DragDropProvider>
