<script lang="ts">
	import { ArrowRight, ArrowUp } from "@lucide/svelte";
	import AppearanceMenu from "#lib/components/appearance-menu.svelte";
	import Duet from "#lib/components/duet.svelte";
	import MarketingFeatureDemos from "#lib/components/marketing-feature-demos.svelte";
	import Wordmark from "#lib/components/wordmark.svelte";
	import { Button } from "#lib/components/ui/button/index.js";
</script>

<svelte:head>
	<title>Partyroom — Karaoke every song ever.</title>
	<meta
		name="description"
		content="Search YouTube or paste a link. Partyroom removes the vocals and syncs the lyrics so you can sing with friends. Free during early access."
	/>
</svelte:head>

{#snippet start(label: string)}
	<Button href="/sign-up?to=%2Fapp" class="h-14 gap-6 rounded-full px-7 text-base">
		{label}
		<ArrowRight class="size-5" />
	</Button>
{/snippet}

<div data-marketing-page id="top" class="mx-auto max-w-[86rem] px-5 sm:px-10 lg:px-16">
	<header class="flex items-center justify-between gap-2 py-5 sm:py-7">
		<Wordmark />
		<nav aria-label="Main navigation" class="flex items-center gap-2 sm:gap-5">
			<a href="#how-it-works" class="hidden text-sm font-medium hover:text-primary sm:block">
				How it works
			</a>
			<AppearanceMenu />
			<Button
				href="/login?to=%2Fapp"
				variant="outline"
				class="rounded-full border-foreground/40 px-5"
			>
				Log in
			</Button>
		</nav>
	</header>

	<main>
		<section
			aria-labelledby="headline"
			class="grid items-center gap-8 pt-8 pb-12 sm:py-14 md:grid-cols-2 lg:pb-24"
		>
			<div>
				<h1
					id="headline"
					class="font-heading text-[clamp(3.4rem,17vw,6rem)] leading-[.98] font-extrabold tracking-[-.055em] [word-spacing:.055em] md:text-[clamp(4rem,8.4vw,7.25rem)]"
				>
					Karaoke<br />every song<br />
					<em class="relative text-primary">
						ever.<svg
							aria-hidden="true"
							viewBox="0 0 240 18"
							class="absolute -bottom-[.04em] left-0 w-[108%] fill-current"
						>
							<path d="M1 14Q103 -8 226 6L239 10Q134 6 7 18Z" />
						</svg>
					</em>
				</h1>
				<p class="mt-10 max-w-[25rem] text-base leading-relaxed text-muted-foreground sm:text-lg">
					Pick a song on YouTube. Partyroom takes out the vocals and syncs the lyrics so you and
					your friends can sing along.
				</p>
				<div class="mt-7 flex flex-wrap items-center gap-x-5 gap-y-3">
					{@render start("Start singing")}
					<span class="text-sm text-muted-foreground">Free during early access</span>
				</div>
			</div>
			<div class="mx-auto w-full max-w-[36rem] md:mr-0"><Duet /></div>
		</section>

		<MarketingFeatureDemos />

		<section
			id="premium"
			class="flex flex-wrap items-center justify-between gap-6 border-y py-12 sm:py-16"
		>
			<div>
				<h2 class="font-heading text-4xl font-bold tracking-tight sm:text-5xl">
					Who’s singing first?
				</h2>
				<p class="mt-4 text-muted-foreground">
					Hosting is free during early access. Friends can join without an account.
				</p>
			</div>
			{@render start("Create account")}
		</section>
	</main>
	<footer class="flex items-center justify-between gap-4 py-8">
		<Wordmark />
		<a href="#top" class="flex items-center gap-2 text-sm hover:text-primary">
			Back to top <ArrowUp size={16} />
		</a>
	</footer>
</div>
