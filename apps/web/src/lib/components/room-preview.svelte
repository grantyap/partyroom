<script lang="ts">
	import {
		AudioLines,
		ListMusic,
		MessageCircle,
		Mic2,
		Pause,
		Play,
		Plus,
		RotateCcw,
		Send,
		SkipForward,
		UserPlus,
	} from "@lucide/svelte";
	import { Avatar, AvatarFallback } from "#lib/components/ui/avatar/index.js";
	import { Badge } from "#lib/components/ui/badge/index.js";
	import { Button } from "#lib/components/ui/button/index.js";
	import { Input } from "#lib/components/ui/input/index.js";
	import * as RoomTabs from "./room/tabs/index.js";
	import KaraokeLyricsOverlay from "./room/playback/karaoke-lyrics-overlay.svelte";

	const songs = [
		{
			title: "After Midnight",
			by: "You",
			line: "We light up the city tonight",
			next: "Until the morning turns it gold",
		},
		{
			title: "Night Drive",
			by: "Maya",
			line: "We took the long way home",
			next: "Just to hear the radio",
		},
		{
			title: "Side B",
			by: "Sam",
			line: "Turn the record over once more",
			next: "My favorite song is on side B",
		},
		{
			title: "Kitchen Disco",
			by: "Maya",
			line: "Dancing in the kitchen after midnight",
			next: "Spinning with the ceiling fan",
		},
		{
			title: "One More Summer",
			by: "You",
			line: "Save me one more summer night",
			next: "And I’ll save the last dance",
		},
	];
	function cue(line: string, start: number) {
		const words = line.split(" ").map((text, i) => ({ text, time: start + i, duration: 1 }));
		return { start, end: start + words.length, words };
	}

	let time = $state(3);
	let playing = $state(false);
	let joined = $state(false);
	let encore = $state(false);
	let track = $state(0);
	let message = $state("");
	let messages = $state<string[]>([]);
	const playlist = $derived(encore ? songs : songs.slice(0, -1));
	const queue = $derived([...playlist.slice(track + 1), ...playlist.slice(0, track)]);
	const current = $derived(playlist[track]);
	const primaryCue = $derived(cue(current.line, 0));
	const secondaryCue = $derived(cue(current.next, primaryCue.end));

	$effect(() => {
		if (!playing) return;
		const timer = setInterval(() => {
			time = Math.min(time + 0.05, primaryCue.end);
			if (time >= primaryCue.end) playing = false;
		}, 50);
		return () => clearInterval(timer);
	});

	function togglePreview() {
		if (time >= primaryCue.end) time = 0;
		playing = !playing;
	}

	function changeTrack(index: number) {
		track = index;
		time = 0;
		playing = true;
	}
</script>

{#snippet avatar(name: string, small = false)}
	<Avatar userId={name} class={small ? "size-5 border-0" : "size-7 ring-2 ring-background"}>
		<AvatarFallback class={small ? "text-[.625rem]" : "text-xs font-semibold"}>
			{name[0]}
		</AvatarFallback>
	</Avatar>
{/snippet}

<section
	aria-label="Interactive room preview"
	id="features"
	class="rounded-[1.5rem] border bg-background p-2.5 shadow-[0_16px_50px_-20px_#21002a55] sm:p-5"
>
	<header class="mb-3 flex items-center justify-between gap-2 px-1 pt-1 sm:mb-5">
		<div class="flex min-w-0 flex-col gap-0.5 sm:flex-row sm:items-center sm:gap-5">
			<h2 class="font-heading text-lg font-bold tracking-tight sm:text-3xl">Friday Night</h2>
			<div class="flex items-center gap-3">
				<div aria-hidden="true" class="hidden -space-x-1.5 sm:flex">
					{@render avatar("You")}
					{@render avatar("Maya")}
					{@render avatar("Sam")}
					{#if joined}{@render avatar("Alex")}{/if}
				</div>
				<span role="status" class="text-xs text-muted-foreground sm:text-sm">
					{joined ? "Alex joined · 4 here" : "3 here"}
				</span>
			</div>
		</div>
		<Button class="rounded-full px-4" onclick={() => (joined = !joined)}>
			{#if joined}<RotateCcw />Reset invite{:else}<UserPlus />Invite Alex{/if}
		</Button>
	</header>
	<div class="grid gap-3 min-[801px]:grid-cols-[minmax(0,1fr)_minmax(19rem,33%)] sm:gap-5">
		<div class="flex min-w-0 flex-col overflow-hidden rounded-2xl bg-[#19131f] text-white">
			<div class="stage relative aspect-video min-h-44 flex-1 overflow-hidden">
				<svg
					aria-hidden="true"
					class="absolute inset-0 size-full"
					viewBox="0 0 800 450"
					preserveAspectRatio="xMidYMid slice"
				>
					<circle cx="400" cy="176" r="84" fill="#ffdf95" />
					<path
						fill="#c16b9e"
						d="M0 127 92 162 147 145 224 193 272 189 390 221 451 195 473 197 616 138 756 193 800 175V450H0Z"
					/>
					<path
						fill="#70407e"
						d="M0 97 88 134 122 135 221 183 263 193 323 225 421 235 516 211 581 179 622 176 754 116 800 114V450H0Z"
					/>
					<path
						fill="#402463"
						d="M0 182 92 193 151 217 220 222 299 254 510 241 618 195 684 186 800 135V450H0Z"
					/>
					<path fill="#211438" d="M0 204 85 216 209 274 362 296 569 270 680 234 800 215V450H0Z" />
				</svg>
				<KaraokeLyricsOverlay
					overlay={{ status: "active", primaryCue, secondaryCue, countdown: null }}
					adjustedTime={time}
					wordTiming
				/>
				<div
					class="absolute inset-x-2 bottom-1 flex items-center gap-1 sm:inset-x-4 sm:bottom-3 sm:gap-3"
				>
					<button
						class="control"
						aria-label={playing ? "Pause lyric preview" : "Play lyric preview"}
						onclick={togglePreview}
					>
						{#if playing}<Pause size={18} fill="currentColor" />{:else}<Play
								size={18}
								fill="currentColor"
							/>{/if}
					</button>
					<button
						class="control"
						aria-label="Next song"
						onclick={() => changeTrack((track + 1) % playlist.length)}
					>
						<SkipForward size={18} />
					</button>
					<span class="text-xs tabular-nums">0:0{Math.floor(time)}</span>
					<input
						aria-label="Song position"
						type="range"
						min="0"
						max={primaryCue.end}
						step="0.05"
						bind:value={time}
						class="mx-2 h-9 min-w-0 flex-1 cursor-pointer accent-[#d3a3ff]"
					/>
					<span class="pr-1 text-xs tabular-nums">0:0{primaryCue.end}</span>
				</div>
			</div>
			<div class="flex items-center gap-3 px-4 py-3 text-sm sm:px-6 sm:py-5 sm:text-base">
				<AudioLines class="size-5 text-[#d2a1ff]" />
				<p class="font-semibold">{current.title}</p>
				<span class="ml-auto text-xs text-[#d7ccdf]">Silent preview</span>
			</div>
		</div>
		<RoomTabs.Root value="queue" workspace cardClass="min-h-94">
			<RoomTabs.List aria-label="Preview activity">
				<RoomTabs.Trigger value="queue">
					<ListMusic size={17} /> Queue <Badge variant="secondary">{queue.length}</Badge>
				</RoomTabs.Trigger>
				<RoomTabs.Trigger value="lyrics"><Mic2 size={17} /> Lyrics</RoomTabs.Trigger>
				<RoomTabs.Trigger value="chat"><MessageCircle size={17} /> Chat</RoomTabs.Trigger>
			</RoomTabs.List>
			<RoomTabs.Content value="queue">
				<div class="flex items-center justify-between px-4 pt-4">
					<h3 class="font-semibold">Up next</h3>
					<p class="text-xs text-muted-foreground">Ready songs first</p>
				</div>
				<ol class="flex-1 p-2">
					{#each queue as song, i (song.title)}
						<li>
							<button
								class="group flex w-full items-center gap-4 rounded-lg px-2 py-2 text-left hover:bg-muted"
								aria-label="Play {song.title}"
								onclick={() => changeTrack(playlist.indexOf(song))}
							>
								<span class="text-xs text-muted-foreground tabular-nums">0{i + 1}</span>
								<span class="flex-1 space-y-1">
									<span class="block font-medium">{song.title}</span>
									<span class="flex items-center gap-1.5 text-xs text-muted-foreground">
										{@render avatar(song.by, true)}
										{song.by} · 0:06
									</span>
								</span>
								<Play size={15} class="text-muted-foreground group-hover:text-primary" />
							</button>
						</li>
					{/each}
				</ol>
				<RoomTabs.Footer class="border-t p-3">
					<Button
						variant="outline"
						class="w-full"
						onclick={() => {
							if (encore && track === songs.length - 1) changeTrack(0);
							encore = !encore;
						}}
					>
						{#if encore}<RotateCcw /> Remove encore{:else}<Plus /> Queue an encore{/if}
					</Button>
				</RoomTabs.Footer>
			</RoomTabs.Content>
			<RoomTabs.Content
				value="lyrics"
				class="justify-center gap-4 p-5 text-xl font-bold tracking-tight"
			>
				<p class="text-primary">{current.line}</p>
				<p class="text-muted-foreground">{current.next}</p>
			</RoomTabs.Content>
			<RoomTabs.Content value="chat">
				<div class="flex-1 space-y-3 p-4" aria-live="polite">
					<p><strong class="text-primary">Maya</strong> Save me the chorus!</p>
					{#if joined}<p><strong class="text-primary">Alex</strong> Who’s up for a duet?</p>{/if}
					{#each messages as text}<p class="wrap-anywhere"><strong>You</strong> {text}</p>{/each}
				</div>
				<form
					class="flex gap-2 border-t p-3"
					onsubmit={(event) => {
						event.preventDefault();
						messages = [...messages.slice(-2), message.trim()];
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
			</RoomTabs.Content>
		</RoomTabs.Root>
	</div>
</section>

<style>
	.stage {
		background:
			radial-gradient(ellipse at 50% 53%, #ffca80 10%, transparent 49%),
			linear-gradient(#42226e, #ca5a93 26%, #ff9067 48%);
	}
	.control {
		display: grid;
		place-items: center;
		width: 2.5rem;
		height: 2.5rem;
		border-radius: 50%;
	}
	.control:hover {
		background: #ffffff30;
	}
</style>
