<script lang="ts">
	import { Button } from "#lib/components/ui/button/index.js";
	import ArrowLeftIcon from "@lucide/svelte/icons/arrow-left";

	let {
		status,
		title = "Something went wrong",
		description = "We couldn't open that page. Head back to your room list and try again.",
		message,
		backHref = "/app",
		backLabel = "Back to rooms",
		onRetry,
	}: {
		status?: number | string;
		title?: string;
		description?: string;
		message?: string | null;
		backHref?: string | null;
		backLabel?: string;
		onRetry?: () => void;
	} = $props();
</script>

<div
	class="mx-auto flex min-h-[65svh] max-w-lg flex-col items-center justify-center gap-5 p-6 text-center"
>
	{#if status !== undefined}
		<p class="font-heading text-7xl font-bold text-primary italic">{status}</p>
	{/if}
	<h1 class="font-heading text-4xl font-bold tracking-tight">
		{#if status === 404}<span role="alert">{message ?? title}</span>{:else}{title}{/if}
	</h1>
	<p class="max-w-sm text-pretty text-muted-foreground">{description}</p>
	{#if message && status !== 404}
		<p role="alert" class="text-sm wrap-anywhere text-destructive">{message}</p>
	{/if}
	<div class="mt-2 flex flex-wrap justify-center gap-3">
		{#if onRetry}
			<Button variant="outline" onclick={onRetry}>Try again</Button>
		{/if}
		{#if backHref}
			<Button href={backHref} class="rounded-full px-5"><ArrowLeftIcon />{backLabel}</Button>
		{/if}
	</div>
</div>
