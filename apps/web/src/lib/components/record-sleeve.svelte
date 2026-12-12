<script lang="ts">
	import logo from "#lib/assets/icons/Partyroom logo.svg";
	import Record from "./record.svelte";
</script>

<div aria-hidden="true" class="relative mx-auto my-[6%] aspect-[1.5] w-[92%] -rotate-12">
	<div class="absolute inset-y-0 right-0 aspect-square"><Record color="#ffce58" /></div>
	<div
		class="absolute inset-y-0 left-0 grid aspect-square place-items-center overflow-hidden rounded-[2%] bg-[#8200da] shadow-lg"
	>
		<img src={logo} alt="" class="w-3/5" />
		<div class="absolute inset-[4%] border border-white/50"></div>
		<div class="absolute inset-y-0 left-0 w-[5%] bg-black/10"></div>
	</div>
</div>
