<script lang="ts">
	import type { Snippet } from "svelte";
	import AppearanceMenu from "../appearance-menu.svelte";
	import Wordmark from "../wordmark.svelte";
	import RecordSleeve from "../record-sleeve.svelte";

	let { title, children }: { title: string; children: Snippet } = $props();
</script>

<svelte:head><title>{title} · Partyroom</title></svelte:head>

<div class="mx-auto flex min-h-svh max-w-6xl flex-col px-6 sm:px-10">
	<header class="flex items-center justify-between py-5 sm:py-7">
		<Wordmark />
		<AppearanceMenu />
	</header>
	<main class="grid flex-1 items-center gap-12 pt-8 pb-20 md:grid-cols-2">
		<div class="mx-auto w-full max-w-sm [&_input]:h-12 [&_input]:bg-card">
			<h1 class="mb-8 font-heading text-4xl font-bold tracking-[-.045em] sm:text-[2.6rem]">
				{title}
			</h1>
			{@render children()}
		</div>
		<div class="hidden md:block"><RecordSleeve /></div>
	</main>
</div>
