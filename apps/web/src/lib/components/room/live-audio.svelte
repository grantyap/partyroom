<script lang="ts">
	import { Button, buttonVariants } from "#lib/components/ui/button/index.js";
	import * as Popover from "#lib/components/ui/popover/index.js";
	import { Mic, MicOff, SlidersHorizontal, Volume2 } from "@lucide/svelte";
	import { vocalEffects } from "#lib/live-audio/effects.js";
	import type { RoomAudio } from "#lib/live-audio/room-audio.svelte.js";

	let {
		audio,
		compact = false,
		members = [],
	}: {
		audio: RoomAudio;
		compact?: boolean;
		members?: { userId: string; name?: string | null }[];
	} = $props();

	// Guests can choose a display name after joining the audio session.
	const singers = $derived(audio.singers.map(singer => ({
		...singer,
		name: members.find(member => singer.identity.startsWith(member.userId + ":"))?.name || singer.name,
	})));
	const live = $derived(audio.mic === "live");
	const muted = $derived(audio.mic === "muted");
	const active = $derived(singers.filter(s => audio.speaking.includes(s.identity)));
</script>

{#if audio.status !== "off"}
	<div class="flex flex-wrap items-center gap-2 bg-[#19131f] px-3 py-2 text-sm text-white sm:px-5">
		{#if audio.status === "failed"}
			<span class="text-xs text-white/75">Live audio unavailable</span>
			<Button variant="ghost" size="sm" onclick={() => void audio.connect()}>Retry audio</Button>
		{:else if audio.status === "connecting"}
			<span class="text-xs text-white/75" role="status">Connecting live audio…</span>
		{:else}
			{#if audio.canPublish}
				<Button
					variant="ghost" size="sm"
					class={live ? "rounded-full bg-emerald-300 text-emerald-950 hover:bg-emerald-200 hover:text-emerald-950" : "rounded-full bg-white/10 hover:bg-white/20 hover:text-white"}
					onclick={() => (muted ? void audio.unmute() : audio.mute())}
				>
					{#if muted}<MicOff /> Unmute{:else if live}<Mic /> Mute{:else}Cancel mic{/if}
				</Button>
			{:else}
				<span class="text-xs text-white/70">Host mic only</span>
			{/if}
			{#if audio.blocked}
				<Button size="sm" variant="secondary" class="rounded-full" onclick={() => void audio.enableSound()}>
					<Volume2 /> Hear vocals
				</Button>
			{/if}
			{#if !compact}
				<div class="min-w-12 flex-1 truncate text-xs">
					{#if active.length}
						<span class="text-emerald-300">Singing · {active.map(s => s.name).join(", ")}</span>
					{:else if singers.length}
						On mic · {singers.map(s => s.name).join(", ")}
					{:else if live}
						<span class="font-semibold text-emerald-300">You’re live</span>
					{:else if audio.canPublish}
						<span class="text-white/65">Join in</span>
					{/if}
				</div>
				{#if audio.canPublish || singers.length}
					<Popover.Root>
						<Popover.Trigger class={buttonVariants({variant: "ghost", size: "sm", class: "rounded-full hover:bg-white/10 hover:text-white"})}>
							<SlidersHorizontal /> Vocals
						</Popover.Trigger>
						<Popover.Content align="end" class="max-h-[min(75dvh,32rem)] w-72 overflow-y-auto rounded-2xl">
							<Popover.Header>
								<Popover.Title>Live vocals</Popover.Title>
								<Popover.Description>Use headphones to avoid feedback.</Popover.Description>
							</Popover.Header>
							{#each singers as singer (singer.track)}
								<label class="grid gap-1">
									<span class="truncate">{singer.name} · volume</span>
									<input class="accent-primary" type="range" min="0" max="100" value={singer.track.getVolume() * 100}
										oninput={e => audio.setVolume(singer, e.currentTarget.valueAsNumber / 100)} />
								</label>
							{/each}
							{#if audio.canPublish}
								<div class="text-xs text-muted-foreground">Everyone hears your mic effects.</div>
								{#each audio.chain as slot, index (index)}
									{@const effect = vocalEffects[slot.effect]}
									<fieldset class="grid gap-2 border-t pt-3">
										<label class="flex items-center justify-between font-semibold">
											{effect.label}
											<input type="checkbox" class="size-4 accent-primary" checked={!slot.bypassed}
												onchange={e => {
													slot.bypassed = !e.currentTarget.checked;
													audio.updateEffect(index);
												}}
											/>
										</label>
										{#if !slot.bypassed}
											{#each effect.parameters as parameter (parameter.id)}
												<label class="grid gap-1 text-xs">
													<span class="flex justify-between">
														{parameter.label}
														<span class="tabular-nums text-muted-foreground">{slot.values[parameter.id]} {parameter.unit}</span>
													</span>
													<input type="range" class="accent-primary" min={parameter.min} max={parameter.max}
														aria-label={effect.label + " " + parameter.label}
														value={slot.values[parameter.id]}
														oninput={e => {
															slot.values[parameter.id] = e.currentTarget.valueAsNumber;
															audio.updateEffect(index);
														}}
													/>
												</label>
											{/each}
										{/if}
									</fieldset>
								{/each}
							{/if}
						</Popover.Content>
					</Popover.Root>
				{/if}
			{/if}
			{#if audio.error}<p role="alert" class="w-full text-xs text-red-200">{audio.error}</p>{/if}
		{/if}
	</div>
{/if}
