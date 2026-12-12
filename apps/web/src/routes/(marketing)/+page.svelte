<script lang="ts">
	import { ArrowRight, ArrowUp } from "@lucide/svelte";
	import AppearanceMenu from "#lib/components/appearance-menu.svelte";
	import RoomPreview from "#lib/components/room-preview.svelte";
	import Wordmark from "#lib/components/wordmark.svelte";
	import { Button } from "#lib/components/ui/button/index.js";

	const steps = [
		[
			"Open a room",
			"Send the link or share a QR code. Friends can join from their phones without signing up.",
		],
		[
			"Pass the mic",
			"Anyone can queue a song from YouTube. Follow the lyrics on your phone while you wait for your turn.",
		],
		[
			"Hit your notes",
			"Change the key to suit your voice. Put the lyrics on the big screen with TV mode.",
		],
	];
</script>

<svelte:head>
	<title>Partyroom — Karaoke every song ever.</title>
	<meta
		name="description"
		content="Turn YouTube videos into karaoke. Start a room, invite your friends and sing along with synced lyrics. Free during early access."
	/>
</svelte:head>

<div data-marketing-page id="top">
	<div class="poster">
		<header
			class="relative mx-auto flex max-w-7xl items-center justify-between gap-2 px-4 py-5 sm:px-10 sm:py-6 [&_img]:ring-2 [&_img]:ring-white"
		>
			<Wordmark />
			<nav aria-label="Main navigation" class="flex items-center gap-2 sm:gap-6">
				<a href="#how-it-works" class="hidden text-sm font-medium hover:underline sm:block">
					How it works
				</a>
				<AppearanceMenu />
				<Button
					href="/login?to=%2Fapp"
					variant="ghost"
					class="rounded-full border border-white/60 px-4 hover:bg-white/15 hover:text-white sm:px-6"
				>
					Log in
				</Button>
			</nav>
		</header>
	</div>

	<main>
		<section
			aria-labelledby="headline"
			class="poster relative isolate px-4 pt-6 pb-9 text-center sm:pt-7 sm:pb-10"
		>
			<div class="grooves" aria-hidden="true"></div>
			<h1
				id="headline"
				class="mx-auto font-heading text-[clamp(2.5rem,13vw,5rem)] leading-[1.05] font-extrabold tracking-[-.036em] sm:text-[clamp(3.3rem,7.9vw,7.75rem)]"
			>
				Karaoke every<br class="sm:hidden" /> song <em class="text-[#ffd25a]">ever.</em>
			</h1>
			<p class="mx-auto mt-5 max-w-[30em] text-base leading-relaxed text-balance sm:text-xl">
				Pick a song on YouTube. Partyroom takes out the vocals and syncs the lyrics so you can sing
				with friends.
			</p>
			<div class="mt-6 flex justify-center">
				<Button
					href="/sign-up?to=%2Fapp"
					class="h-14 gap-5 rounded-full bg-[#ffd25a] px-7 text-base font-bold text-[#291330] hover:bg-[#ffdf8c]"
				>
					Start singing for free <ArrowRight />
				</Button>
			</div>
		</section>

		<div class="relative mx-auto max-w-[72rem] px-3 sm:px-8">
			<RoomPreview />
		</div>

		<section
			id="how-it-works"
			aria-labelledby="how-heading"
			class="mx-auto max-w-[72rem] px-6 py-16 sm:px-8 sm:py-24"
		>
			<h2 id="how-heading" class="font-heading text-4xl font-bold tracking-[-.03em] sm:text-6xl">
				How it works
			</h2>
			<ol class="mt-7 grid gap-7 sm:mt-10 md:grid-cols-3 md:gap-10">
				{#each steps as [title, copy], i}
					<li class="border-t border-foreground/30 pt-4">
						<h3 class="flex items-baseline gap-3 text-xl font-semibold tracking-tight">
							<span class="font-heading text-2xl font-bold text-primary italic" aria-hidden="true">
								0{i + 1}
							</span>
							{title}
						</h3>
						<p class="mt-2 leading-relaxed text-muted-foreground">{copy}</p>
					</li>
				{/each}
			</ol>
		</section>

		<section
			id="premium"
			class="ticket mx-auto flex max-w-[68rem] flex-col overflow-hidden bg-[#ffd25a] text-[#291330] sm:flex-row sm:items-stretch sm:rounded-2xl"
		>
			<div
				class="flex flex-1 flex-wrap items-center justify-between gap-6 px-7 py-10 sm:px-12 sm:py-14"
			>
				<div>
					<h2 class="font-heading text-4xl font-extrabold tracking-[-.03em] lg:text-5xl">
						Who’s singing <em>first?</em>
					</h2>
					<p class="mt-3">Hosting is free during early access.</p>
				</div>
				<Button
					href="/sign-up?to=%2Fapp"
					class="h-12 gap-4 rounded-full bg-[#291330] px-6 text-base text-white hover:bg-[#56206a]"
				>
					Create account <ArrowRight />
				</Button>
			</div>
			<div
				aria-hidden="true"
				class="flex h-20 justify-center border-t-2 border-dashed border-[#291330]/50 p-5 sm:h-auto sm:w-36 sm:border-t-0 sm:border-l-2 sm:p-8"
			>
				<div class="barcode w-full"></div>
			</div>
		</section>
	</main>
	<footer
		class="mx-auto flex max-w-[72rem] items-center justify-between gap-4 px-5 py-10 sm:px-8 sm:py-14"
	>
		<Wordmark />
		<a href="#top" class="flex items-center gap-2 text-sm font-medium hover:text-primary">
			Back to top <ArrowUp size={16} />
		</a>
	</footer>
</div>

<style>
	.poster {
		--ink: #640db0;
		color: #fffaf3;
		background: var(--ink);
		--ring: #ffd25a;
	}
	:global(.dark) .poster {
		--ink: #360963;
	}
	header :global(button[aria-label="Appearance"]:hover) {
		background: #ffffff24;
	}
	.grooves {
		position: absolute;
		pointer-events: none;
		inset: 0 0 -12rem;
		background: var(--ink);
		z-index: -1;
		overflow: hidden;
	}
	.grooves::before,
	.grooves::after {
		content: "";
		position: absolute;
		bottom: 0;
		width: clamp(12rem, 35vw, 32rem);
		aspect-ratio: 1;
		background: repeating-radial-gradient(
			circle at bottom left,
			transparent 0 14px,
			#ffffff27 15px 16px
		);
		mask: radial-gradient(100% 100% at bottom left, black 60%, transparent 100%);
	}
	.grooves::before {
		left: -5%;
	}
	.grooves::after {
		right: -5%;
		transform: scaleX(-1);
	}
	@media (max-width: 40rem) {
		.grooves {
			bottom: -5rem;
		}
		.grooves::before,
		.grooves::after {
			width: 15rem;
		}
		.ticket {
			width: calc(100% - 2rem);
			border-radius: 1rem;
			mask:
				radial-gradient(circle at 0 calc(100% - 5rem), transparent 10px, black 11px) left / 51% 100%
					no-repeat,
				radial-gradient(circle at 100% calc(100% - 5rem), transparent 10px, black 11px) right / 51%
					100% no-repeat;
		}
	}
	@media (min-width: 40rem) {
		.ticket {
			width: calc(100% - 4rem);
			mask:
				radial-gradient(circle at calc(100% - 9rem) 0, transparent 12px, black 13px) top / 100% 51%
					no-repeat,
				radial-gradient(circle at calc(100% - 9rem) 100%, transparent 12px, black 13px) bottom /
					100% 51% no-repeat;
		}
	}
	.barcode {
		background: repeating-linear-gradient(
			90deg,
			currentColor 0 2px,
			transparent 2px 4px,
			currentColor 4px 5px,
			transparent 5px 7px,
			currentColor 7px 11px,
			transparent 11px 14px,
			currentColor 14px 15px,
			transparent 15px 19px
		);
	}
</style>
