<script lang="ts">
	import {
		ListMusic,
		MessageCircle,
		Pause,
		Play,
		Plus,
		RotateCcw,
		Send,
		UserPlus,
	} from "@lucide/svelte";
	import { Button } from "#lib/components/ui/button/index.js";
	import { Input } from "#lib/components/ui/input/index.js";
	import KaraokeLyricLine from "./room/playback/karaoke-lyric-line.svelte";
	import type { KaraokeCue } from "#lib/karaoke.js";

	const steps = [
		["Start a room", "Send friends the link or let them scan your QR code."],
		[
			"Pick a song",
			"Search YouTube or paste a video link. Anyone in the room can add to the queue.",
		],
		[
			"Sing together",
			"Follow the words on your phone or switch to TV mode. Everyone sees the same line at the same time.",
		],
	];
	const cue: KaraokeCue = {
		start: 0,
		end: 6,
		words: "This is our night to sing"
			.split(" ")
			.map((text, time) => ({ text, time, duration: 1 })),
	};
	let time = $state(2.5);
	let playing = $state(false);
	let joined = $state(false);
	let tab = $state<"queue" | "chat">("queue");
	let queued = $state(false);
	let message = $state("");
	let sentMessage = $state("");

	$effect(() => {
		if (!playing) return;
		const timer = setInterval(() => {
			time = Math.min(time + 0.05, cue.end);
			if (time >= cue.end) playing = false;
		}, 50);
		return () => clearInterval(timer);
	});

	function togglePreview() {
		if (time >= cue.end) time = 0;
		playing = !playing;
	}
</script>

<section
	id="how-it-works"
	aria-labelledby="how-heading"
	class="grid items-center gap-10 border-t py-14 md:grid-cols-[1fr_1.2fr] md:gap-16 lg:py-24"
>
	<div>
		<h2
			id="how-heading"
			class="font-heading text-4xl font-bold tracking-[-.045em] sm:text-5xl lg:text-6xl"
		>
			How it works
		</h2>
		<ol class="mt-9 space-y-7">
			{#each steps as [title, copy], i}
				<li class="flex items-baseline gap-5">
					<span aria-hidden="true" class="font-heading text-2xl font-bold text-primary italic">
						0{i + 1}
					</span>
					<div>
						<h3 class="text-lg font-semibold tracking-tight">{title}</h3>
						<p class="mt-1 max-w-sm leading-relaxed text-muted-foreground">{copy}</p>
					</div>
				</li>
			{/each}
		</ol>
	</div>

	<section
		aria-label="Interactive room preview"
		id="features"
		class="min-w-0 overflow-hidden rounded-2xl border bg-card"
	>
		<header class="flex items-center justify-between gap-2 px-4 py-3 sm:px-6">
			<h3 class="font-heading text-lg font-bold tracking-tight">Room preview</h3>
			<Button size="sm" variant="ghost" class="text-primary" onclick={() => (joined = !joined)}>
				{#if joined}<RotateCcw />Reset invite{:else}<UserPlus />Invite Alex{/if}
			</Button>
		</header>
		<div class="bg-[#19131f] px-5 pt-12 pb-4 text-center text-white">
			<KaraokeLyricLine
				{cue}
				currentTime={time}
				wordTiming
				wordProgress
				class="demo-lyrics text-xl font-bold tracking-tight sm:text-2xl lg:text-3xl"
			/>
			<p class="mt-2 text-sm text-[#c8bed3]">Let the whole room sing along</p>
			<div class="mt-7 flex items-center gap-3">
				<button
					class="grid size-10 shrink-0 place-items-center rounded-full bg-white/10 hover:bg-white/20"
					aria-label={playing ? "Pause lyric preview" : "Play lyric preview"}
					onclick={togglePreview}
				>
					{#if playing}<Pause size={16} fill="currentColor" />{:else}<Play
							size={16}
							fill="currentColor"
						/>{/if}
				</button>
				<input
					aria-label="Song position"
					type="range"
					min="0"
					max={cue.end}
					step="0.05"
					bind:value={time}
					class="h-9 min-w-0 flex-1 cursor-pointer accent-[#d3a3ff]"
				/>
				<span class="text-xs tabular-nums">0:0{Math.floor(time)} / 0:06</span>
			</div>
		</div>
		<div class="flex items-center gap-4 border-b px-4 text-sm sm:gap-6 sm:px-6">
			<button class="panel-button" aria-pressed={tab === "queue"} onclick={() => (tab = "queue")}>
				<ListMusic size={16} />Queue {queued ? 2 : 1}
			</button>
			<button class="panel-button" aria-pressed={tab === "chat"} onclick={() => (tab = "chat")}>
				<MessageCircle size={16} />Chat
			</button>
			<span role="status" class="ml-auto text-xs text-muted-foreground">
				{joined ? "Alex joined · 2 here" : "1 here"}
			</span>
		</div>
		<div class="min-h-40 space-y-3 p-4 text-sm sm:px-6">
			{#if tab === "queue"}
				{#each queued ? ["Night Drive", "One More Summer"] : ["Night Drive"] as song}
					<div class="flex items-center justify-between gap-2">
						<span class="font-medium">{song}</span>
						<span class="text-xs text-muted-foreground">
							{song === "Night Drive" ? "3:42" : "4:16"}
						</span>
					</div>
				{/each}
				<Button size="sm" variant="outline" onclick={() => (queued = !queued)}>
					{#if queued}<RotateCcw /> Reset queue{:else}<Plus /> Queue an encore{/if}
				</Button>
			{:else}
				{#if joined}<p><strong class="text-primary">Alex</strong> Who’s up for a duet?</p>{/if}
				{#if sentMessage}<p class="wrap-anywhere"><strong>You</strong> {sentMessage}</p>
				{:else if !joined}<p class="text-muted-foreground">Try sending a message.</p>{/if}
				<form
					class="flex gap-2"
					onsubmit={(event) => {
						event.preventDefault();
						sentMessage = message.trim();
						message = "";
					}}
				>
					<Input
						aria-label="Preview chat message"
						placeholder="Message the room…"
						maxlength={120}
						required
						bind:value={message}
					/>
					<Button type="submit" size="icon" aria-label="Send" disabled={!message.trim()}>
						<Send />
					</Button>
				</form>
			{/if}
		</div>
	</section>
</section>

<style>
	:global(.demo-lyrics [data-lyric-word]) {
		display: inline-block;
		margin-inline: 0.14em;
		color: transparent;
		background: linear-gradient(
			90deg,
			#ffcf54 var(--karaoke-progress),
			white var(--karaoke-progress)
		);
		background-clip: text;
	}
	.panel-button {
		display: flex;
		align-items: center;
		gap: 0.4rem;
		padding-block: 0.9rem;
		border-bottom: 2px solid transparent;
		font-weight: 500;
	}
	.panel-button[aria-pressed="true"] {
		color: var(--primary);
		border-color: currentColor;
	}
</style>
