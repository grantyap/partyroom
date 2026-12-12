<script lang="ts">
  import * as Avatar from "#lib/components/ui/avatar/index.js";
  import { onMount } from "svelte";
  import AnchorHighlight from "#lib/components/anchor-highlight.svelte";
  import PremiumPanel from "#lib/components/premium-panel.svelte";
  import type { PageProps } from "./$types";
  let { data }: PageProps = $props();
  const sections = [
    { id: "account", label: "Account" },
    { id: "email", label: "Email" },
    { id: "billing", label: "Billing" },
  ];
  let active = $state("account");
  let content = $state<HTMLDivElement | null>(null);
  let navigation = $state<HTMLElement | null>(null);

  onMount(() => {
    function updateActive() {
      if (!content || !navigation) return;
      if (window.scrollY > 0 && window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 2) {
        active = sections[sections.length - 1].id;
        return;
      }
      const threshold = window.matchMedia("(min-width: 768px)").matches ? 100 : navigation.getBoundingClientRect().bottom + 24;
      active = sections.findLast(({ id }) => {
        const element = content?.querySelector(`#${id}`);
        return element && element.getBoundingClientRect().top <= threshold;
      })?.id ?? "account";
    }
    function updateHash() {
      const id = window.location.hash.slice(1);
      if (sections.some((section) => section.id === id)) active = id;
      else updateActive();
    }
    const observer = new ResizeObserver(() => {
      updateActive();
      if (document.documentElement.scrollHeight <= window.innerHeight) updateHash();
    });
    if (content) observer.observe(content);
    window.addEventListener("scroll", updateActive, { passive: true });
    window.addEventListener("resize", updateActive);
    window.addEventListener("hashchange", updateHash);
    updateHash();
    return () => {
      observer.disconnect();
      window.removeEventListener("hashchange", updateHash);
      window.removeEventListener("scroll", updateActive);
      window.removeEventListener("resize", updateActive);
    };
  });
</script>

<svelte:head><title>Settings · Partyroom</title></svelte:head>

<div class="mx-auto max-w-5xl px-5 py-9 sm:px-8 sm:py-14">
  <h1 class="mb-6 font-heading text-4xl font-bold tracking-[-.045em] sm:mb-10 sm:text-5xl">Settings</h1>
  <div class="grid items-start gap-6 md:grid-cols-[12rem_minmax(0,1fr)] md:gap-10">
    <nav bind:this={navigation} aria-label="Settings sections" class="sticky top-16 z-10 border-b bg-background py-2 md:top-24 md:border-b-0 md:py-0">
      <ul class="flex flex-wrap gap-1 md:flex-col">
        {#each sections as section}
          <li>
            <a href={`#${section.id}`} onclick={() => active = section.id}
              aria-current={active === section.id ? "location" : undefined}
              class="block rounded-lg px-2 py-2.5 text-sm font-medium text-muted-foreground hover:bg-muted hover:text-foreground aria-[current=location]:bg-accent aria-[current=location]:text-primary sm:px-3">
              {section.label}
            </a>
          </li>
        {/each}
      </ul>
    </nav>
    <div bind:this={content} class="min-w-0 rounded-2xl border bg-card px-5 py-2 sm:px-8">
      <AnchorHighlight id="account" class="scroll-mt-36 md:scroll-mt-24">
        <section aria-labelledby="account-heading">
          <header class="flex items-center gap-4 border-b py-6">
            {#if data.user}
              <Avatar.Root userId={data.user._id} class="size-12">
                {#if data.user.image}<Avatar.Image src={data.user.image} alt="" />{/if}
                <Avatar.Fallback class="text-lg font-semibold">{data.user.name?.slice(0,1).toUpperCase() || "P"}</Avatar.Fallback>
              </Avatar.Root>
            {/if}
            <div class="min-w-0">
              <h2 id="account-heading" class="text-sm text-muted-foreground">Account</h2>
              <p class="text-lg font-semibold tracking-tight wrap-anywhere">{data.user?.name}</p>
            </div>
          </header>
          <PremiumPanel settingsPage />
        </section>
      </AnchorHighlight>
    </div>
  </div>
</div>
