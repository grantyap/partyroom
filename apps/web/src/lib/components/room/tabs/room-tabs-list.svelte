<script lang="ts">
	import * as Tabs from "#lib/components/ui/tabs/index.js";
	import { cn } from "#lib/utils.js";
	import type { ComponentProps } from "svelte";

	type ListProps = ComponentProps<typeof Tabs.List>;

	let {
		ref = $bindable(null),
		children,
		class: className,
		...restProps
	}: ListProps = $props();
</script>

<div class="shrink-0 border-b px-2 sm:px-3" data-slot="room-tabs-list">
	<Tabs.List bind:ref variant="line" class={cn("group-data-horizontal/tabs:h-12 w-full gap-0 p-0 [&>button]:gap-1 [&>button]:px-1 [&>button]:text-[.8125rem] [&>button]:font-semibold", className)} {...restProps}>
		{@render children?.()}
	</Tabs.List>
</div>
