<script lang="ts">
	import logo from "#lib/assets/icons/Partyroom logo.svg";
	let { rooms = false }: { rooms?: boolean } = $props();
</script>

<a
	href={rooms ? "/app" : "/"}
	aria-label={rooms ? "Partyroom rooms" : "Partyroom home"}
	class="inline-flex shrink-0 items-center gap-2.5 text-[1.35rem] font-bold tracking-[-0.055em]"
>
	<img class="size-8 rounded-lg" src={logo} alt="" />
	Partyroom
</a>
