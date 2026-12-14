<script lang="ts">
	import { page } from "$app/state";
	import { capabilities, hasCapability } from "#lib/capabilities.js";
	import ErrorState from "#lib/components/error-state.svelte";

	const canViewRooms = $derived(hasCapability(page.data.user, capabilities.rooms.list));
</script>

<svelte:head>
	<title>{page.status === 404 ? "Not found" : "Something went wrong"} · Partyroom</title>
</svelte:head>

<ErrorState
	status={page.status}
	message={page.error?.message}
	description={page.status === 404
		? "Check the room link or ask the host to send you a new one."
		: "We couldn’t open that page. Please try again."}
	backHref={canViewRooms ? "/app" : "/"}
	backLabel={canViewRooms ? "Back to rooms" : "Partyroom home"}
/>
