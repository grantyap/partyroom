<script lang="ts">
	let { color = "#d2a1ff" }: { color?: string } = $props();
</script>

<svg viewBox="0 0 100 100" aria-hidden="true" class="size-full">
	<circle cx="50" cy="50" r="49" fill="#211929" stroke="#51445f" />
	<g fill="none" stroke="#4b4057">
		{#each [26, 29, 32, 36, 39, 42, 45] as radius}
			<circle cx="50" cy="50" r={radius} />
		{/each}
	</g>
	<path
		d="M20 14A47 47 0 0 1 43 4L47 26A24 24 0 0 0 35 32ZM80 86A47 47 0 0 1 57 96L53 74A24 24 0 0 0 65 68Z"
		fill="#fff"
		opacity=".12"
	/>
	<circle cx="50" cy="50" r="20" fill={color} />
	<circle cx="50" cy="50" r="4" fill="#211929" />
</svg>
