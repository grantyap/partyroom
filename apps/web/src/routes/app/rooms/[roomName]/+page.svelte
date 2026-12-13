<script lang="ts">
	import { untrack } from "svelte";
	import LiveAudio from "#lib/components/room/live-audio.svelte";
	import { RoomAudio } from "#lib/live-audio/room-audio.svelte.js";
	import { refreshAll } from "$app/navigation";
	import { authClient } from "#lib/auth-client.js";
	import { capabilities, hasCapability } from "#lib/capabilities.js";
	import { toChatOverlayMessages } from "#lib/chat-overlay-messages.js";
	import ErrorState from "#lib/components/error-state.svelte";
	import {
		RoomChat,
		RoomLyrics,
		RoomPermissions,
		type ChatMessage,
		type RoomMemberPermission,
	} from "#lib/components/room/index.js";
	import RoomMembersPopover from "#lib/components/room/chat/room-members-popover.svelte";
	import * as Playback from "#lib/components/room/playback/index.js";
	import * as RoomTabs from "#lib/components/room/tabs/index.js";
	import { Button, buttonVariants } from "#lib/components/ui/button/index.js";
	import * as Drawer from "#lib/components/ui/drawer/index.js";
	import { createUuidInAnyContext } from "#lib/context-uuid.js";
	import { Presence } from "#lib/presence.svelte.js";
	import { AudioLines, ListMusic, MessageCircle, Mic2, Tv, UserPlus } from "@lucide/svelte";
	import Record from "#lib/components/record.svelte";
	import SettingsIcon from "@lucide/svelte/icons/settings";
	import { useAuth } from "@mmailaender/convex-better-auth-svelte/svelte";
	import { api } from "@partyroom/backend/convex/_generated/api.js";
	import type { Id } from "@partyroom/backend/convex/_generated/dataModel.js";
	import { isRoomError, roomErrorCodes } from "@partyroom/backend/convex/roomErrors";
	import { useAction, useMutation, useQuery } from "convex-svelte";
	import type { PageProps } from "./$types";

	const { params, data }: PageProps = $props();
	const auth = useAuth();

	let panelTab = $state("queue");
	let settingsOpen = $state(false);
	let joinAttempted = $state(false);
	let joinError = $state<string | null>(null);
	let settingsError = $state<string | null>(null);
	let displayName = $state("");

	const room = useQuery(
		api.rooms.getRoomByName,
		() => (auth.isAuthenticated ? { name: params.roomName } : "skip"),
		() => ({ initialData: data.room ?? undefined }),
	);
	const roomData = $derived(room.data ?? data.room);
	const roomId = $derived(roomData?._id ?? null);
	const playback = useQuery(api.playback.get, () => (roomId ? { roomId } : "skip"));
	const messages = useQuery(api.chat.getMessages, () => (roomId ? { room: roomId } : "skip"));
	const sendMessage = useMutation(api.chat.sendMessage);
	const updateMemberPermissions = useMutation(api.rooms.updateMemberPermissions);

	const presence = new Presence({
		roomId: () => roomId,
		userId: () => data.user?._id ?? null,
	});

	const onlineUsers = $derived((presence.current ?? []).filter(({ online }) => online));
	const overlayMessages = $derived(toChatOverlayMessages(messages.data));
	const canViewRoomList = $derived(hasCapability(data.user, capabilities.rooms.list));
	const isGuest = $derived(data.user?.isAnonymous === true);
	const premiumRequired = $derived(
		isRoomError(room.error, roomErrorCodes.PREMIUM_REQUIRED) ||
			isRoomError(playback.error, roomErrorCodes.PREMIUM_REQUIRED) ||
			(!room.data && data.premiumRequired),
	);
	const roomError = $derived.by(() => {
		if (!room.error) return null;
		return isRoomError(room.error, roomErrorCodes.ROOM_NOT_FOUND)
			? "This room does not exist or is no longer available."
			: "Unable to load this room.";
	});

	$effect(() => {
		const serverName = data.user?.name;
		if (serverName && serverName !== displayName) {
			displayName = serverName;
		}
	});

	$effect(() => {
		if (auth.isLoading) return;

		if (auth.isAuthenticated) {
			// Allow a fresh guest session if this page stays mounted after logout.
			joinAttempted = false;
			return;
		}

		if (joinAttempted) return;

		joinAttempted = true;

		void signInAsGuest();
	});

	const joinAudio = useAction(api.liveAudio.join);
	let audio = $state.raw<RoomAudio>();
	const openMic = $derived(roomData?.memberPermissions.useMicrophone ?? true);

	$effect(() => {
		const id = roomId;
		const userId = data.user?._id;
		if (!id || !userId || !auth.isAuthenticated || roomError || premiumRequired || joinError) return;
		const session = new RoomAudio(() => joinAudio({ roomId: id }), openMic);
		audio = session;
		untrack(() => void session.connect());
		return () => {
			session.dispose();
			audio = undefined;
		};
	});

	async function signInAsGuest() {
		joinError = null;
		try {
			const result = await authClient.signIn.anonymous();
			if (result.error) {
				throw new Error(result.error.message);
			}

			await refreshAll();
		} catch (cause) {
			joinError = cause instanceof Error ? cause.message : "Unable to join this room as a guest";
		}
	}

	function retryGuestSignIn() {
		joinAttempted = false;
		joinError = null;
	}

	function handleGuestName(name: string) {
		displayName = name;
	}

	async function onMessage(body: string) {
		const currentRoomId = roomId;
		const currentUser = data.user;
		if (!currentRoomId || !currentUser) return;

		const clientMessageId = createUuidInAnyContext();
		await sendMessage(
			{ room: currentRoomId, body, clientMessageId },
			{
				optimisticUpdate: (store, args) => {
					const currentMessages = store.getQuery(api.chat.getMessages, {
						room: args.room,
					});
					if (!currentMessages) return;

					const optimisticMessage = {
						_id: clientMessageId as Id<"messages">,
						_creationTime: Date.now(),
						room: args.room,
						body: args.body,
						clientMessageId,
						user: {
							_id: currentUser._id,
							name: displayName || currentUser.name || undefined,
						},
					} satisfies ChatMessage;

					store.setQuery(
						api.chat.getMessages,
						{ room: args.room },
						[...currentMessages, optimisticMessage].slice(-50),
					);
				},
			},
		);
	}

	async function setMemberPermission(permission: RoomMemberPermission, enabled: boolean) {
		const current = roomData?.memberPermissions;
		if (!current || !roomId) return;
		settingsError = null;
		try {
			await updateMemberPermissions({
				roomId,
				memberPermissions: { ...current, [permission]: enabled },
			});
		} catch {
			settingsError =
				"We couldn’t update room settings. Check that your Premium subscription is active and try again.";
			throw new Error(settingsError);
		}
	}
</script>

<svelte:head>
	<title>{roomData?.name.replaceAll("-", " ") ?? params.roomName} · Partyroom</title>
</svelte:head>

{#if joinError}
	<ErrorState
		title="Unable to join room"
		description="We couldn't open this room as a guest. Try again or head back to your room list."
		message={joinError}
		onRetry={retryGuestSignIn}
		backLabel="All rooms"
		backHref={canViewRoomList ? "/app" : null}
	/>
{:else if premiumRequired}
	<ErrorState
		title="Hosting is paused"
		description="This room’s host needs an active Premium subscription. If this is your room, review your billing settings. Otherwise, ask the host to restore Premium."
		backLabel={canViewRoomList ? "Settings" : "Partyroom home"}
		backHref={canViewRoomList ? "/app/settings#billing" : "/"}
	/>
{:else if roomError}
	<ErrorState
		title="Unable to load room"
		description={roomError}
		backLabel="All rooms"
		backHref={canViewRoomList ? "/app" : null}
	/>
{:else if !auth.isAuthenticated || !data.user || !roomId}
	<div
		class="mx-auto flex min-h-[50dvh] w-full max-w-md flex-col items-center justify-center gap-2 p-6 text-center"
	>
		<div
			class="size-6 animate-spin rounded-full border-2 border-muted-foreground border-t-transparent"
		></div>
		<p class="text-sm text-muted-foreground">Joining {params.roomName}…</p>
	</div>
{:else}
	{@const activeRoomId = roomId}
	<div
		class="mx-auto flex h-[calc(100dvh-4.0625rem)] min-h-[35rem] max-w-[100rem] flex-col px-3 pb-[max(.75rem,env(safe-area-inset-bottom))] sm:px-7 sm:pb-6"
	>
		<Playback.Root roomId={activeRoomId} {overlayMessages}>
			<header
				class="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 py-3 sm:gap-x-4 sm:py-5 min-[801px]:grid-cols-[minmax(0,1fr)_auto_auto]"
			>
				<h1
					class="line-clamp-2 font-heading text-lg leading-tight font-bold tracking-tight capitalize sm:text-3xl min-[801px]:truncate"
					title={roomData?.name}
				>
					{roomData?.name.replaceAll("-", " ")}
				</h1>
				<div
					class="col-start-1 flex items-center gap-2 text-xs text-muted-foreground min-[801px]:col-start-2 min-[801px]:text-sm"
				>
					<div class="hidden min-[801px]:flex"><RoomMembersPopover members={onlineUsers} /></div>
					<span>{onlineUsers.length} here</span>
				</div>
				<div
					class="col-start-2 row-span-2 row-start-1 flex items-center gap-1 sm:gap-3 min-[801px]:col-start-3 min-[801px]:row-span-1 min-[801px]:row-start-1"
				>
					<Playback.TvMode>
						{#snippet children({ active, toggle })}
							<Button
								variant="outline"
								aria-label="TV mode"
								aria-pressed={active}
								onclick={toggle}
								class="rounded-full px-3 sm:px-4"
								title="TV mode"
							>
								<Tv /> <span class="hidden sm:inline">TV mode</span>
							</Button>
						{/snippet}
					</Playback.TvMode>
					<Playback.Share>
						{#snippet trigger({ props })}
							<button {...props} class={buttonVariants({ class: "rounded-full px-3 sm:px-5" })}>
								<UserPlus class="max-[359px]:hidden" /> Invite
							</button>
						{/snippet}
					</Playback.Share>
					{#if playback.data?.permissions.updateRoom}
						<Button
							variant="ghost"
							size="icon"
							aria-label="Room settings"
							onclick={() => (settingsOpen = true)}
						>
							<SettingsIcon />
						</Button>
					{/if}
				</div>
			</header>

			<div
				class="grid min-h-0 flex-1 grid-rows-[auto_minmax(0,1fr)] gap-3 min-[801px]:grid-cols-[minmax(0,1fr)_clamp(21rem,30vw,27rem)] min-[801px]:grid-rows-1 min-[801px]:gap-5"
			>
				<section
					class="flex min-h-0 min-w-0 flex-col overflow-hidden rounded-2xl bg-[#19131f] text-white"
					aria-label="Player"
				>
					<div
						class="flex h-[min(29dvh,54vw)] min-h-0 items-center justify-center [container-type:size] min-[801px]:h-auto min-[801px]:flex-1"
						class:bg-black={!!playback.data?.current}
					>
						<Playback.Player
							class="w-full rounded-none border-0 shadow-none [&:not(.fixed)]:max-w-[calc(100cqh*16/9)] [&:not(.fixed)]:bg-transparent"
						>
							{#snippet tvAudio()}
								{#if audio}<LiveAudio {audio} compact />{/if}
							{/snippet}
							{#snippet empty({ hasQueuedMedia })}
								<div
									class="flex aspect-video w-full flex-col items-center justify-center gap-3 px-2 text-center sm:gap-5"
								>
									<div class="relative size-[clamp(2.75rem,24cqh,8rem)] shrink-0">
										<div class="size-full" class:preparing={hasQueuedMedia}><Record /></div>
										<svg
											class="absolute -top-1 -right-[35%] w-[44%] fill-[#ffcf54]"
											viewBox="0 0 52 52"
											aria-hidden="true"
										>
											<path
												d="M18 0Q20 18 35 21Q19 22 16 42Q15 24 0 21Q16 20 18 0M43 27Q43 37 52 39Q43 40 42 52Q41 40 33 39Q41 37 43 27"
											/>
										</svg>
									</div>
									<h2
										class="font-heading text-[clamp(1.05rem,5.3cqw,2.75rem)] leading-tight font-bold tracking-tight"
									>
										{hasQueuedMedia
											? "Preparing your song…"
											: playback.data?.permissions.addToQueue
												? "Pick the first song"
												: "Waiting for the first song"}
									</h2>
									{#if hasQueuedMedia}
										<p class="text-xs text-[#d7ccdf] sm:text-sm">
											Playback starts when a song is ready.
										</p>
									{/if}
								</div>
							{/snippet}
						</Playback.Player>
					</div>
					<Playback.NowPlaying>
						{#snippet children({ title })}
							{#if title}
								<div class="flex items-center gap-3 px-4 py-3 sm:px-6 sm:py-5">
									<AudioLines class="size-5 shrink-0 text-[#d2a1ff]" />
									<h2 class="truncate text-sm font-semibold sm:text-base" {title}>
										{title}
									</h2>
								</div>
							{/if}
						{/snippet}
					</Playback.NowPlaying>
					{#if audio}<LiveAudio {audio} members={onlineUsers} />{/if}
					<Playback.Error class="px-4 pb-3 text-red-300" />
				</section>

				<RoomTabs.Root bind:value={panelTab} workspace>
					<RoomTabs.List aria-label="Room activity">
						<RoomTabs.Trigger value="queue">
							<ListMusic size={17} /> Queue <Playback.QueueCount />
						</RoomTabs.Trigger>
						<RoomTabs.Trigger value="lyrics"><Mic2 size={17} /> Lyrics</RoomTabs.Trigger>
						<RoomTabs.Trigger value="chat"><MessageCircle size={17} /> Chat</RoomTabs.Trigger>
					</RoomTabs.List>
					<RoomTabs.Content value="queue"><Playback.Queue /></RoomTabs.Content>
					<RoomTabs.Content value="lyrics">
						<RoomLyrics active={panelTab === "lyrics"} />
					</RoomTabs.Content>
					<RoomTabs.Content value="chat">
						<RoomChat
							messages={messages.data ?? []}
							canSend={playback.data?.permissions.sendChat ?? false}
							members={onlineUsers}
							active={panelTab === "chat"}
							guest={isGuest}
							guestUserId={data.user?._id}
							guestName={displayName}
							onGuestName={handleGuestName}
							{onMessage}
						/>
					</RoomTabs.Content>
				</RoomTabs.Root>
			</div>
		</Playback.Root>
	</div>
	{#if playback.data?.permissions.updateRoom && roomData}
		<Drawer.Root bind:open={settingsOpen}>
			<Drawer.Content class="mx-auto max-w-lg">
				<Drawer.Header>
					<Drawer.Title>Room settings</Drawer.Title>
					<Drawer.Description>
						Choose what visitors can do. Changes save automatically.
					</Drawer.Description>
				</Drawer.Header>
				<div class="overflow-y-auto px-4 pb-4">
					{#if settingsError}<p class="text-sm text-destructive" role="alert">
							{settingsError}
						</p>{/if}
					<RoomPermissions
						permissions={roomData.memberPermissions}
						hasLiveAudio={!!audio && audio.status !== "off"}
						onChange={setMemberPermission}
					/>
				</div>
				<Drawer.Footer><Button onclick={() => (settingsOpen = false)}>Done</Button></Drawer.Footer>
			</Drawer.Content>
		</Drawer.Root>
	{/if}
{/if}

<style>
	@media (prefers-reduced-motion: no-preference) {
		.preparing {
			animation: spin 4s linear infinite;
		}
	}
	@keyframes spin {
		to {
			transform: rotate(360deg);
		}
	}
</style>
