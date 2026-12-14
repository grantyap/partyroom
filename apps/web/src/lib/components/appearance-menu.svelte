<script lang="ts">
	import { Monitor, Moon, Sun } from "@lucide/svelte";
	import { userPrefersMode } from "mode-watcher";
	import * as Menu from "#lib/components/ui/dropdown-menu/index.js";
	import { buttonVariants } from "#lib/components/ui/button/index.js";

	const modes = [
		{ value: "light", label: "Light", icon: Sun },
		{ value: "dark", label: "Dark", icon: Moon },
		{ value: "system", label: "System", icon: Monitor },
	] as const;
</script>

<Menu.Root>
	<Menu.Trigger
		aria-label="Appearance"
		title="Appearance"
		class={buttonVariants({ variant: "ghost", size: "icon" })}
	>
		<Sun class="size-[1.15rem] dark:hidden" />
		<Moon class="hidden size-[1.15rem] dark:block" />
	</Menu.Trigger>
	<Menu.Content align="end" class="min-w-40 rounded-xl bg-popover">
		<Menu.Label>Appearance</Menu.Label>
		<Menu.RadioGroup bind:value={userPrefersMode.current}>
			{#each modes as option}
				<Menu.RadioItem value={option.value} class="rounded-md">
					<option.icon />
					{option.label}
				</Menu.RadioItem>
			{/each}
		</Menu.RadioGroup>
	</Menu.Content>
</Menu.Root>
