<!--
@component
Displays one sortable queue item using data and permissions from `Playback.Root`.

Use this inside `Playback.QueueList`. The default view shows the title, status,
duration, processing progress, and remove button. Add a `children` snippet to
replace that content while keeping the sortable item shell.

@see `Playback.QueueList` for the drag-and-drop provider.

@example
```svelte
<Playback.QueueList>
  {#snippet children({ items })}
    <ul>
      {#each items as item, index (item._id)}
        <Playback.QueueItem {item} {index}>
          {#snippet children({ title })}<span>{title}</span>{/snippet}
        </Playback.QueueItem>
      {/each}
    </ul>
  {/snippet}
</Playback.QueueList>
```
-->
<script lang="ts" module>
	import type { Playback, RoomMediaItem } from "../../types";

	export type QueueItemData = Playback["queue"][number];
	export type QueueItemRenderProps = {
		item: QueueItemData;
		media?: RoomMediaItem;
		title: string;
		duration?: number;
		canRemove: boolean;
		remove: () => void;
	};
</script>

<script lang="ts">
	import TextScroller from "#lib/components/text-scroller/text-scroller.svelte";
	import {
		Avatar,
		AvatarFallback,
		AvatarImage,
	} from "#lib/components/ui/avatar/index.js";
	import { Button } from "#lib/components/ui/button/index.js";
	import { RotateCcw, Trash2 } from "@lucide/svelte";
	import { api } from "@partyroom/backend/convex/_generated/api.js";
	import {
		formatRoomError,
		isRoomError,
		roomErrorCodes,
	} from "@partyroom/backend/convex/roomErrors";
	import { useMutation } from "convex-svelte";
	import type { Snippet } from "svelte";
	import { formatDuration } from "../../media-format";
	import MediaProgressPopover from "../../media/media-progress-popover.svelte";
	import { usePlayback } from "../context.svelte";
	import { getQueueListErrorReporter } from "./context";
	import SortableQueueItem from "./sortable-queue-item.svelte";

	let {
		item,
		index,
		onError,
		children,
	}: {
		item: QueueItemData;
		index: number;
		onError?: (message: string | null) => void;
		children?: Snippet<[QueueItemRenderProps]>;
	} = $props();

	const playbackContext = usePlayback();
	const listReportError = getQueueListErrorReporter();
	const removeItem = useMutation(api.playback.remove);
	const reprocessItem = useMutation(api.media.jobs.reprocess);
	let removing = $state(false);
	let retrying = $state(false);
	let actionError = $state<string | null>(null);

	const media = $derived(playbackContext.mediaById.get(item.roomMedia));
	const title = $derived(
		item.kind === "ready"
			? item.title
			: (media?.title ??
					(item.kind === "failed" ? "Unavailable media" : "Processing media…")),
	);
	const duration = $derived(
		item.kind === "ready"
			? (item.durationSeconds ?? undefined)
			: media?.duration,
	);
	const canRemove = $derived(
		playbackContext.playback?.permissions.removeFromQueue ?? false,
	);
	const canRetry = $derived(
		item.kind === "failed" &&
			(playbackContext.playback?.permissions.addToQueue ?? false),
	);

	async function remove() {
		if (removing) return;
		removing = true;
		const reportRemoveError = onError ?? listReportError;
		actionError = null;
		reportRemoveError?.(null);
		try {
			await removeItem(
				{
					roomId: playbackContext.roomId,
					queueItemKey: item._id,
				},
				{
					optimisticUpdate: (store, args) => {
						const current = store.getQuery(api.playback.get, {
							roomId: args.roomId,
						});
						if (!current) return;
						store.setQuery(
							api.playback.get,
							{ roomId: args.roomId },
							{
								...current,
								playback: {
									...current.playback,
									queueRevision: current.playback.queueRevision + 1,
								},
								queue: current.queue.filter(
									(entry) => entry._id !== args.queueItemKey,
								),
							},
						);
					},
				},
			);
		} catch (cause) {
			if (isRoomError(cause, roomErrorCodes.QUEUE_ITEM_NOT_FOUND)) {
				return;
			}
			const message = formatRoomError(cause, "Unable to remove song");
			if (reportRemoveError) reportRemoveError(message);
			else actionError = message;
		} finally {
			removing = false;
		}
	}

	async function retry() {
		if (retrying) return;
		retrying = true;
		actionError = null;
		try {
			await reprocessItem(
				{
					roomId: playbackContext.roomId,
					roomMediaId: item.roomMedia,
				},
				{
					optimisticUpdate: (store, args) => {
						const current = store.getQuery(api.playback.get, {
							roomId: args.roomId,
						});
						if (!current) return;
						store.setQuery(
							api.playback.get,
							{ roomId: args.roomId },
							{
								...current,
								playback: {
									...current.playback,
									queueRevision: current.playback.queueRevision + 1,
								},
								queue: current.queue.map((entry) =>
									entry.roomMedia === args.roomMediaId &&
									entry.kind === "failed"
										? {
												_id: entry._id,
												roomMedia: entry.roomMedia,
												addedBy: entry.addedBy,
												createdAt: entry.createdAt,
												kind: "processing" as const,
												availability: "processing" as const,
											}
										: entry,
								),
							},
						);
					},
				},
			);
		} catch (cause) {
			actionError = formatRoomError(cause, "Unable to retry song");
		} finally {
			retrying = false;
		}
	}

	const renderProps: QueueItemRenderProps = $derived({
		item,
		media,
		title,
		duration,
		canRemove,
		remove: () => void remove(),
	});
</script>

<SortableQueueItem
	id={item._id}
	{index}
	label={title}
	disabled={!playbackContext.playback?.permissions.reorderQueue}
>
	{#if children}
		{@render children(renderProps)}
	{:else}
		<div class="min-w-0 flex-1 space-y-1.5">
			<TextScroller {title} class="text-sm font-medium">
				{title}
			</TextScroller>
			<div class="flex min-w-0 items-center gap-1.5 text-[0.65rem] text-muted-foreground">
				<Avatar userId={item.addedBy._id} class="size-4 border-0">
					{#if item.addedBy.image}<AvatarImage src={item.addedBy.image} alt="" />{/if}
					<AvatarFallback class="text-[0.5rem]">{item.addedBy.name.slice(0, 1).toUpperCase()}</AvatarFallback>
				</Avatar>
				<span class="truncate">{item.addedBy.name}</span>
				{#if formatDuration(duration)}<span aria-hidden="true">·</span><span class="shrink-0 tabular-nums">{formatDuration(duration)}</span>{/if}
				{#if item.availability !== "ready"}
					<span class="shrink-0" class:text-destructive={item.availability === "failed"}>· {item.availability === "processing" ? "Processing…" : "Unavailable"}</span>
				{/if}
			</div>
			{#if item.kind === "failed" && item.message}
				<p class="truncate text-xs text-destructive" title={item.message}>
					{item.message}
				</p>
			{/if}
			{#if actionError}
				<p class="truncate text-xs text-destructive" role="alert" title={actionError}>
					{actionError}
				</p>
			{/if}
		</div>
		{#if item.availability === "processing" && media}
			<MediaProgressPopover
				title={media.title ?? "Resolving media…"}
				steps={media.steps}
			/>
		{/if}
		{#if canRetry}
			<Button
				variant="ghost"
				size="icon"
				class="size-10 shrink-0 rounded-lg text-muted-foreground hover:text-foreground"
				aria-label={`Retry ${title}`}
				title="Retry processing"
				disabled={retrying || removing}
				onclick={() => void retry()}
			>
				<RotateCcw class={retrying ? "animate-spin" : ""} />
			</Button>
		{/if}
		{#if canRemove}
			<Button
				variant="ghost"
				size="icon"
				class="size-10 shrink-0 rounded-lg text-muted-foreground hover:text-destructive"
				aria-label={`Remove ${title} from queue`}
				disabled={removing || retrying}
				onclick={() => void remove()}
			>
				<Trash2 />
			</Button>
		{/if}
	{/if}
</SortableQueueItem>
