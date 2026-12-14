<script lang="ts">
	import { goto } from "$app/navigation";
	import { Button } from "#lib/components/ui/button/index.js";
	import RecordSleeve from "#lib/components/record-sleeve.svelte";
	import Record from "#lib/components/record.svelte";
	import { ArrowRight, Plus } from "@lucide/svelte";
	import { useAuth } from "@mmailaender/convex-better-auth-svelte/svelte";
	import { api } from "@partyroom/backend/convex/_generated/api.js";
	import { useMutation, useQuery } from "convex-svelte";

	const auth = useAuth();
	const rooms = useQuery(api.rooms.getRooms, () => (auth.isAuthenticated ? {} : "skip"));
	const recentRooms = useQuery(api.rooms.getRecentRooms, () =>
		auth.isAuthenticated ? {} : "skip",
	);

	const createRoom = useMutation(api.rooms.createRoom);
	let creating = $state(false);
	let createError = $state<string | null>(null);

	async function create() {
		if (creating) return;
		creating = true;
		createError = null;
		try {
			const room = await createRoom({});
			await goto(`/app/rooms/${room.name}`);
		} catch {
			createError = "We couldn’t create your room. Please try again.";
		} finally {
			creating = false;
		}
	}

	const firstRoom = $derived(rooms.data?.length === 0);
	const colors = ["#edb9ff", "#ffcc58", "#9de3d1", "#ff9c98"];
</script>

<svelte:head><title>Rooms · Partyroom</title></svelte:head>

{#snippet createButton()}
	<Button
		class="h-11 rounded-full px-5"
		disabled={creating || !auth.isAuthenticated}
		onclick={create}
	>
		<Plus />
		{creating ? "Creating…" : "Create room"}
	</Button>
{/snippet}

{#snippet roomLink(name: string, detail: string)}
	<a
		href="/app/rooms/{name}"
		data-sveltekit-preload-data="off"
		class="group flex min-w-0 items-center gap-4 rounded-xl border bg-card p-4 transition-colors hover:border-primary sm:p-5"
	>
		<div
			class="size-12 shrink-0 motion-safe:transition-transform motion-safe:group-hover:rotate-45"
		>
			<Record color={colors[name.charCodeAt(0) % colors.length]} />
		</div>
		<div class="min-w-0 flex-1">
			<p class="truncate font-semibold tracking-tight capitalize">{name.replaceAll("-", " ")}</p>
			<p class="mt-1 text-sm wrap-anywhere text-muted-foreground">{detail}</p>
		</div>
		<ArrowRight class="size-5 shrink-0 text-muted-foreground group-hover:text-primary" />
	</a>
{/snippet}

<div class="mx-auto max-w-5xl space-y-10 px-5 py-9 sm:px-8 sm:py-14">
	<header class="flex items-center justify-between gap-2">
		<h1 class="font-heading text-4xl font-bold tracking-[-.045em] sm:text-5xl">Rooms</h1>
		{#if !firstRoom && (rooms.data || rooms.error)}{@render createButton()}{/if}
	</header>

	{#if createError}<p class="text-sm text-destructive" role="alert">{createError}</p>{/if}
	{#if firstRoom}
		<section
			class="flex flex-col-reverse items-center justify-between gap-6 rounded-2xl bg-accent px-6 py-8 text-center sm:flex-row sm:px-12 sm:text-left"
		>
			<div>
				<h2 class="font-heading text-3xl font-bold tracking-tight sm:text-4xl">
					Host your first room
				</h2>
				<p class="mt-3 mb-6 max-w-sm leading-relaxed">
					Pick a song, then share the room link with friends so they can sing along.
				</p>
				{@render createButton()}
			</div>
			<div class="w-40 shrink-0 sm:w-2/5 sm:max-w-64"><RecordSleeve /></div>
		</section>
	{:else if rooms.error}
		<p role="alert" class="text-destructive">Couldn’t load your rooms. Please refresh the page.</p>
	{:else if rooms.data}
		<section>
			<h2 class="mb-4 text-lg font-semibold tracking-tight">Your rooms</h2>
			<ul class="grid gap-3 md:grid-cols-2">
				{#each rooms.data as room (room._id)}
					<li class="min-w-0">
						{@render roomLink(
							room.name,
							"Created " +
								new Date(room._creationTime).toLocaleDateString([], { dateStyle: "medium" }),
						)}
					</li>
				{/each}
			</ul>
		</section>
	{:else}
		<p role="status" class="text-sm text-muted-foreground">Loading rooms…</p>
	{/if}

	<section>
		<h2 class="mb-4 text-lg font-semibold tracking-tight">Recent rooms</h2>
		{#if recentRooms.error}
			<p role="alert" class="text-sm text-destructive">
				Couldn’t load recent rooms. Please refresh the page.
			</p>
		{:else if recentRooms.data?.length === 0}
			<p class="border-t pt-4 text-sm text-muted-foreground">
				Rooms you join from a shared link will appear here.
			</p>
		{:else if recentRooms.data}
			<ul class="grid gap-3 md:grid-cols-2">
				{#each recentRooms.data as room (room._id)}
					<li class="min-w-0">
						{@render roomLink(
							room.name,
							`Hosted by ${room.owner.name || "Unknown"} · Visited ${new Date(room.lastVisitedAt).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })}`,
						)}
					</li>
				{/each}
			</ul>
		{/if}
	</section>
</div>
