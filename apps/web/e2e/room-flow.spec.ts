import { expect, test, type Page } from "@playwright/test";
import { expectLiveAudio, observeAudio } from "./support/live-audio";

const workerControlUrl = `http://127.0.0.1:${process.env.E2E_WORKER_CONTROL_PORT ?? 4199}`;

let currentRunId = "run";

function songUrl(id: string, params: Record<string, string | number | boolean> = {}) {
  const uniqueId = `${id}-${currentRunId}`;
  const url = new URL(`https://e2e.example.test/${uniqueId}`);
  url.searchParams.set("id", uniqueId);
  for (const [key, value] of Object.entries(params)) {
    url.searchParams.set(key, typeof value === "boolean" ? (value ? "1" : "0") : String(value));
  }
  return url.toString();
}

async function setWorkerHold(stage: string, name: string) {
  const response = await fetch(
    `${workerControlUrl}/hold?stage=${encodeURIComponent(stage)}&name=${encodeURIComponent(name)}`,
    { method: "POST" },
  );
  expect(response.ok).toBe(true);
}

async function releaseWorkerHold(name: string) {
  const response = await fetch(`${workerControlUrl}/release?name=${encodeURIComponent(name)}`, {
    method: "POST",
  });
  expect(response.ok).toBe(true);
}

async function signUpAndCreateRoom(page: Page, suffix: string) {
  const password = "partyroom-test-password-123";
  await page.goto("/sign-up", { waitUntil: "networkidle" });
  await page.getByLabel("Full Name", { exact: true }).fill(`Test Host ${suffix}`);
  await page.getByLabel("Email", { exact: true }).fill(`host-${suffix}-${Date.now()}@partyroom.test`);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByLabel("Confirm Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: /create account/i }).click();
  await expect(page).toHaveURL(/\/app$/);

  await page.getByRole("button", { name: /create room/i }).click();
  await expect(page).toHaveURL(/\/app\/rooms\/[^/]+$/);
  await expect(page.getByText("Ready songs first")).toBeVisible();
  return page.url();
}

async function pausePlayback(page: Page) {
  await expect
    .poll(async () => page.evaluate(() => document.querySelector("video")?.paused ?? null))
    .toBe(false);
  await page.locator("media-player").hover();
  await page.locator("media-play-button").click();
  await expect
    .poll(async () => page.evaluate(() => document.querySelector("video")?.paused ?? null))
    .toBe(true);
}

async function resumePlayback(page: Page) {
  await page.locator("media-player").hover();
  await page.locator("media-play-button").click();
  await expect
    .poll(async () => page.evaluate(() => document.querySelector("video")?.paused ?? null))
    .toBe(false);
}

async function queueSong(page: Page, url: string) {
  const input = page.getByRole("combobox", { name: /Search YouTube/ });
  await input.fill(url);
  await page.getByRole("button", { name: "Add song" }).click();
  await expect(input).toHaveValue("");
}

async function closePopover(page: Page) {
  const popover = page.locator("[data-popover-content]");
  if (await popover.count()) {
    await page.keyboard.press("Escape");
    await expect(popover).toHaveCount(0);
  }
}

async function selectSongKey(page: Page, label: string) {
  const popover = page.locator("[data-popover-content]");
  if (!(await popover.isVisible())) {
    await page.locator("media-player").hover();
    await page.getByRole("button", { name: "Player settings" }).click();
    await expect(popover).toBeVisible();
  }
  const songKeyButton = popover.getByRole("button", { name: /Song key/ });
  if (await songKeyButton.isVisible()) {
    await songKeyButton.click();
  }
  await popover.getByText(label, { exact: true }).click();
}

async function dragQueueItem(page: Page, sourceLabel: string, targetLabel: string) {
  const source = page.getByRole("button", { name: sourceLabel });
  const target = page.getByRole("button", { name: targetLabel });
  const sourceBox = await source.boundingBox();
  const targetBox = await target.boundingBox();
  if (!sourceBox || !targetBox) throw new Error("Missing bounding box for drag handles");

  await page.mouse.move(sourceBox.x + sourceBox.width / 2, sourceBox.y + sourceBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(
    targetBox.x + targetBox.width / 2,
    targetBox.y + targetBox.height / 2,
    { steps: 12 },
  );
  await page.mouse.up();
}

function trackPageErrors(page: Page) {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(`console.error: ${message.text()}`);
  });
  return errors;
}

test.describe("Room flow", () => {
  test.beforeEach(async ({}, testInfo) => {
    currentRunId = `${Date.now()}-${testInfo.retry}`;
    await fetch(`${workerControlUrl}/reset`, { method: "POST" });
  });

  test("handles failed-only queue, retry recovery, native 0-semitone playback, and lyrics", async ({
    page,
  }) => {
    const errors = trackPageErrors(page);
    await signUpAndCreateRoom(page, "retry");

    await expect(page.getByText("1 here", { exact: true }).first()).toBeVisible();
    await expect(page.getByText("Pick the first song")).toBeVisible();

    await queueSong(
      page,
      songUrl("retryable-1", { title: "Retryable Song", fail: true, retrySucceeds: true }),
    );

    const queuePanel = page.getByRole("tabpanel", { name: /Queue/ });
    await expect(queuePanel.getByText("Video is private or unavailable")).toBeVisible();
    await expect(queuePanel.getByRole("button", { name: /Retry/i })).toBeVisible();
    // Failed-only queue should not pretend music is still on its way.
    await expect(page.getByText("Pick the first song")).toBeVisible();
    await expect(page.getByText("Preparing your song…")).toHaveCount(0);

    await queuePanel.getByRole("button", { name: /Retry/i }).click();

    const playerRegion = page.getByRole("region", { name: "Player" });
    await expect(playerRegion.getByRole("heading", { name: "Retryable Song" })).toBeVisible();

    await expect
      .poll(async () =>
        page.evaluate(() => {
          const video = document.querySelector("video");
          return video
            ? {
                paused: video.paused,
                muted: video.muted,
                readyState: video.readyState,
                currentTime: video.currentTime,
              }
            : null;
        }),
      )
      .toMatchObject({ paused: false, muted: false });

    await expect(page.getByText("Ready to join the party?")).toHaveCount(0);

    await page.getByRole("tab", { name: "Lyrics" }).click();
    const lyricsPanel = page.getByRole("tabpanel", { name: "Lyrics" });
    await expect(lyricsPanel.getByText("Welcome")).toBeVisible();
    await expect(lyricsPanel.getByText("Partyroom")).toBeVisible();
    await expect(lyricsPanel.getByText("sing")).toBeVisible();

    // Both lyric lines should clear the playback controls on a narrow phone.
    await page.setViewportSize({ width: 320, height: 640 });
    await page.locator("media-player").hover();
    const controls = page.locator("media-controls-group");
    await expect(controls).toBeVisible();
    const lastLine = page.locator("[data-karaoke-overlay-state] p").last();
    await expect(lastLine).toBeVisible();
    const lineBottom = await lastLine.evaluate((line) => line.getBoundingClientRect().bottom);
    expect(lineBottom).toBeLessThanOrEqual(
      await controls.evaluate((bar) => bar.getBoundingClientRect().top),
    );

    expect(errors).toEqual([]);
  });

  test("promotes ready songs past held jobs, persists drag reorder, removes optimistically, and keeps progress monotonic", async ({
    page,
  }) => {
    const errors = trackPageErrors(page);
    await signUpAndCreateRoom(page, "queue");

    const holdName = `slow-${currentRunId}`;
    await queueSong(page, songUrl("slow-1", { title: "Slow Processing Song", hold: holdName }));
    await expect(page.getByText("Preparing your song…")).toBeVisible();
    await expect(
      page.getByRole("button", { name: "View processing progress for Slow Processing Song" }),
    ).toContainText("%");

    // Ready-first promotion skips the held job while preserving its queue position.
    await queueSong(page, songUrl("beta-1", { title: "Song Beta" }));
    const playerRegion = page.getByRole("region", { name: "Player" });
    await expect(playerRegion.getByRole("heading", { name: "Song Beta" })).toBeVisible();
    // Pause Song Beta so the 15s fixture does not auto-advance while testing queue actions.
    await pausePlayback(page);

    await queueSong(page, songUrl("gamma-1", { title: "Song Gamma" }));
    await queueSong(page, songUrl("delta-1", { title: "Song Delta" }));

    const queueItems = page.getByRole("tabpanel", { name: /Queue/ }).getByRole("listitem");
    await expect(queueItems).toHaveCount(3);
    await expect(queueItems.nth(0)).toContainText("Slow Processing Song");
    await expect(queueItems.nth(1)).toContainText("Song Gamma");
    await expect(queueItems.nth(2)).toContainText("Song Delta");
    // Wait until Gamma and Delta finish processing so drag targets have stable asset keys.
    await expect(queueItems.nth(1)).not.toContainText("Processing…");
    await expect(queueItems.nth(2)).not.toContainText("Processing…");

    await dragQueueItem(page, "Reorder Song Delta", "Reorder Song Gamma");

    await expect(queueItems.nth(0)).toContainText("Slow Processing Song");
    await expect(queueItems.nth(1)).toContainText("Song Delta");
    await expect(queueItems.nth(2)).toContainText("Song Gamma");

    // Allow the reorder Convex mutation to commit before reloading (UI updated optimistically).
    await page.waitForTimeout(750);
    await page.reload();
    await expect(playerRegion.getByRole("heading", { name: "Song Beta" })).toBeVisible();
    await expect(queueItems).toHaveCount(3);
    await expect(queueItems.nth(0)).toContainText("Slow Processing Song");
    await expect(queueItems.nth(1)).toContainText("Song Delta");
    await expect(queueItems.nth(2)).toContainText("Song Gamma");

    // Optimistic remove clears Song Gamma cleanly.
    await page.getByRole("button", { name: "Remove Song Gamma from queue" }).click();
    await expect(queueItems).toHaveCount(2);
    await expect(queueItems.nth(0)).toContainText("Slow Processing Song");
    await expect(queueItems.nth(1)).toContainText("Song Delta");

    // Watch progress percentage while releasing the held job to confirm it never jumps backwards.
    await page.evaluate(() => {
      const history: number[] = [];
      const record = () => {
        const button = document.querySelector(
          'button[aria-label="View processing progress for Slow Processing Song"]',
        );
        const match = button?.textContent?.match(/(\d+)%/);
        if (!match) return;
        const value = Number(match[1]);
        if (history[history.length - 1] !== value) history.push(value);
      };
      record();
      const observer = new MutationObserver(record);
      observer.observe(document.body, { childList: true, subtree: true, characterData: true });
      (window as unknown as Record<string, unknown>).__progressHistory = history;
      (window as unknown as Record<string, unknown>).__progressObserver = observer;
    });

    await releaseWorkerHold(holdName);
    await expect(
      page.getByRole("button", { name: "View processing progress for Slow Processing Song" }),
    ).toHaveCount(0);

    const history = await page.evaluate(() => {
      const win = window as unknown as {
        __progressHistory?: number[];
        __progressObserver?: MutationObserver;
      };
      win.__progressObserver?.disconnect();
      return win.__progressHistory ?? [];
    });
    expect(history.length).toBeGreaterThan(0);
    for (let index = 1; index < history.length; index++) {
      expect(history[index]).toBeGreaterThanOrEqual(history[index - 1]!);
    }

    expect(errors).toEqual([]);
  });

  test("lazily transposes 0 -> +1 -> +2 -> 0, preserves local mute, and keeps presence on tab hide", async ({
    page,
  }) => {
    const errors = trackPageErrors(page);
    await signUpAndCreateRoom(page, "transpose");

    await queueSong(page, songUrl("transpose-1", { title: "Transpose Track" }));
    const playerRegion = page.getByRole("region", { name: "Player" });
    await expect(playerRegion.getByRole("heading", { name: "Transpose Track" })).toBeVisible();

    await expect
      .poll(async () => page.evaluate(() => document.querySelector("video")?.muted ?? null))
      .toBe(false);

    // 0 -> +1 activates lazy Web Audio transposition and mutes the native <video> element.
    await selectSongKey(page, "+1 semitone");
    const badge = page.locator('[title="Song transposition in semitones"]');
    await expect(badge).toHaveText("+1 semitone");
    await expect
      .poll(async () => page.evaluate(() => document.querySelector("video")?.muted ?? null))
      .toBe(true);

    // +1 -> +2 reuses the audio output cleanly.
    await selectSongKey(page, "+2 semitones");
    await expect(badge).toHaveText("+2 semitones");
    await expect
      .poll(async () => page.evaluate(() => document.querySelector("video")?.muted ?? null))
      .toBe(true);

    // +2 -> 0 disposes transposition and restores native unmuted audio.
    await selectSongKey(page, "Original");
    await expect(badge).toHaveCount(0);
    await expect
      .poll(async () => page.evaluate(() => document.querySelector("video")?.muted ?? null))
      .toBe(false);

    // Local mute toggled while transposed is preserved when returning to Original (0).
    await closePopover(page);
    await pausePlayback(page);
    await selectSongKey(page, "+1 semitone");
    await expect(badge).toHaveText("+1 semitone");
    await expect
      .poll(async () => page.evaluate(() => document.querySelector("video")?.muted ?? null))
      .toBe(true);

    await closePopover(page);
    await page.locator("media-player").focus();
    await page.keyboard.press("m");

    await selectSongKey(page, "Original");
    await expect(badge).toHaveCount(0);
    await expect
      .poll(async () => page.evaluate(() => document.querySelector("video")?.muted ?? null))
      .toBe(true);

    await closePopover(page);
    await page.locator("media-player").focus();
    await page.keyboard.press("m");
    await expect
      .poll(async () => page.evaluate(() => document.querySelector("video")?.muted ?? null))
      .toBe(false);

    // Switching away from the tab should not disconnect presence or pause solo playback.
    await resumePlayback(page);
    await page.evaluate(() => {
      Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
      Object.defineProperty(document, "hidden", { value: true, configurable: true });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await page.waitForTimeout(1500);
    await expect(page.getByText("1 here", { exact: true }).first()).toBeVisible();
    expect(await page.evaluate(() => document.querySelector("video")?.paused ?? true)).toBe(false);
    await page.evaluate(() => {
      Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
      Object.defineProperty(document, "hidden", { value: false, configurable: true });
      document.dispatchEvent(new Event("visibilitychange"));
    });

    expect(errors).toEqual([]);
  });

  test("shows lyrics enrichment status until synced lyrics arrive and syncs a second guest tab", async ({
    browser,
    page,
  }) => {
    const errors = trackPageErrors(page);
    const roomUrl = await signUpAndCreateRoom(page, "lyrics");

    const lyricsHoldName = `lyrics-${currentRunId}`;
    await setWorkerHold("transcribe", lyricsHoldName);
    await queueSong(
      page,
      songUrl("delayed-lyrics-1", {
        title: "Delayed Lyrics Song",
      }),
    );

    const playerRegion = page.getByRole("region", { name: "Player" });
    await expect(playerRegion.getByRole("heading", { name: "Delayed Lyrics Song" })).toBeVisible();
    await pausePlayback(page);

    await page.getByRole("tab", { name: "Lyrics" }).click();
    const lyricsPanel = page.getByRole("tabpanel", { name: "Lyrics" });
    await expect(lyricsPanel.getByText("Generating synced lyrics…")).toBeVisible();
    await expect(lyricsPanel.getByText("Transcribed and aligned chunk 1 of 2")).toBeVisible();
    await expect(lyricsPanel.getByText("63%")).toBeVisible();

    await releaseWorkerHold(lyricsHoldName);
    await expect(lyricsPanel.getByText("Welcome")).toBeVisible();
    await expect(lyricsPanel.getByText("Partyroom")).toBeVisible();

    // Open a separate guest context to verify real multi-user presence & room sync.
    const guestContext = await browser.newContext();
    const guestPage = await guestContext.newPage();
    const guestErrors = trackPageErrors(guestPage);
    try {
      await guestPage.goto(roomUrl);
      await expect(
        guestPage.getByRole("region", { name: "Player" }).getByRole("heading", {
          name: "Delayed Lyrics Song",
        }),
      ).toBeVisible();
      await expect(page.getByText("2 here", { exact: true }).first()).toBeVisible();

      // Resume on host and verify the guest player actually syncs and advances near the host.
      await resumePlayback(page);

      const syncButton = guestPage.getByRole("button", { name: /Sync video/i });
      await expect
        .poll(async () => {
          if (await syncButton.isVisible()) return "needs-gesture";
          const state = await guestPage.evaluate(() => {
            const video = document.querySelector("video");
            return video ? { paused: video.paused, currentTime: video.currentTime } : null;
          });
          return state && !state.paused ? "playing" : "waiting";
        })
        .not.toBe("waiting");

      if (await syncButton.isVisible()) {
        await syncButton.click();
        await expect(syncButton).toHaveCount(0);
      }

      const initialGuestTime = await guestPage.evaluate(
        () => document.querySelector("video")?.currentTime ?? 0,
      );
      await expect
        .poll(async () =>
          guestPage.evaluate(() => {
            const video = document.querySelector("video");
            return video ? { paused: video.paused, currentTime: video.currentTime } : null;
          }),
        )
        .toMatchObject({ paused: false });
      await expect
        .poll(async () =>
          guestPage.evaluate(() => document.querySelector("video")?.currentTime ?? 0),
        )
        .toBeGreaterThan(initialGuestTime + 0.5);

      const [hostTime, guestTime] = await Promise.all([
        page.evaluate(() => document.querySelector("video")?.currentTime ?? 0),
        guestPage.evaluate(() => document.querySelector("video")?.currentTime ?? 0),
      ]);
      expect(Math.abs(guestTime - hostTime)).toBeLessThan(3);
      expect(guestErrors).toEqual([]);
    } finally {
      await guestPage.close({ runBeforeUnload: true }).catch(() => undefined);
      await guestContext.close();
    }

    expect(errors).toEqual([]);
  });

  test("enforces live guest permissions, syncs chat and skip across host and guest, and updates presence on leave", async ({
    browser,
    page,
  }) => {
    const errors = trackPageErrors(page);
    const roomUrl = await signUpAndCreateRoom(page, "collab");

    await queueSong(page, songUrl("collab-1", { title: "Opening Track" }));
    const hostPlayer = page.getByRole("region", { name: "Player" });
    await expect(hostPlayer.getByRole("heading", { name: "Opening Track" })).toBeVisible();
    await pausePlayback(page);

    const guestContext = await browser.newContext();
    const guestPage = await guestContext.newPage();
    const guestErrors = trackPageErrors(guestPage);
    try {
      await guestPage.goto(roomUrl);
      const guestPlayer = guestPage.getByRole("region", { name: "Player" });
      await expect(guestPlayer.getByRole("heading", { name: "Opening Track" })).toBeVisible();
      await expect(page.getByText("2 here", { exact: true }).first()).toBeVisible();

      // Default permissions allow guests to add songs, but not skip/control playback.
      await queueSong(guestPage, songUrl("collab-2", { title: "Guest Pick" }));
      const hostQueue = page.getByRole("tabpanel", { name: /Queue/ });
      await expect(hostQueue.getByText("Guest Pick")).toBeVisible();
      await expect(guestPage.getByRole("button", { name: "Skip to next song" })).toHaveCount(0);

      // Host disables Add songs and enables Control playback in Room settings.
      await page.getByRole("button", { name: "Room settings" }).click();
      const addSongsSwitch = page.getByRole("switch", { name: "Add songs" });
      await expect(addSongsSwitch).toHaveAttribute("aria-checked", "true");
      await addSongsSwitch.click();
      await expect(addSongsSwitch).toHaveAttribute("aria-checked", "false");

      await expect(
        guestPage.getByText("The host is choosing the music for this room."),
      ).toBeVisible();
      await expect(guestPage.getByRole("combobox", { name: /Search YouTube/ })).toHaveCount(0);

      const controlSwitch = page.getByRole("switch", { name: "Control playback" });
      await expect(controlSwitch).toHaveAttribute("aria-checked", "false");
      await controlSwitch.click();
      await expect(controlSwitch).toHaveAttribute("aria-checked", "true");
      await page.getByRole("button", { name: "Done" }).click();

      // Guest opens Chat (filling the name prompt if shown) and sends a message that syncs to the host.
      await guestPage.getByRole("tab", { name: "Chat" }).click();
      const chatNameInput = guestPage.getByLabel("Chat name");
      const chatMessageInput = guestPage.getByLabel("Chat message");
      await expect(chatNameInput.or(chatMessageInput)).toBeVisible();
      if (await chatNameInput.isVisible()) {
        await chatNameInput.fill("Guest Singer");
        await guestPage.getByRole("button", { name: "Continue to chat" }).click();
      }
      await expect(chatMessageInput).toBeVisible();
      await chatMessageInput.fill("Ready to sing!");
      await guestPage.getByRole("button", { name: "Send message" }).click();

      await page.getByRole("tab", { name: "Chat" }).click();
      const hostChat = page.getByRole("tabpanel", { name: "Chat" });
      await expect(hostChat.getByText("Ready to sing!")).toBeVisible();

      // Now that guest has playback control, skipping advances both host and guest to Guest Pick.
      await guestPage.locator("media-player").hover();
      await guestPage.getByRole("button", { name: "Skip to next song" }).click();
      await expect(guestPlayer.getByRole("heading", { name: "Guest Pick" })).toBeVisible();
      await expect(hostPlayer.getByRole("heading", { name: "Guest Pick" })).toBeVisible();

      expect(guestErrors).toEqual([]);
    } finally {
      await guestPage.close({ runBeforeUnload: true }).catch(() => undefined);
      await guestContext.close();
    }

    // Closing the guest page disconnects presence and updates the host room count back to 1.
    await expect(page.getByText("1 here", { exact: true }).first()).toBeVisible();
    expect(errors).toEqual([]);
  });

  test("renders a clean 404 error state for a non-existent room", async ({ page }) => {
    await signUpAndCreateRoom(page, "missing");
    await page.goto(`/app/rooms/non-existent-room-${currentRunId}`);
    await expect(page.getByRole("button", { name: "Appearance" })).toHaveCount(1);
    await expect(page.getByText("404", { exact: true })).toBeVisible();
    await expect(page.getByRole("alert")).toHaveText("Not Found");
    await expect(page.getByRole("link", { name: /Back to rooms/i })).toBeVisible();
  });

  test("combines YouTube search and direct links and shows picks before resolution", async ({ page }) => {
    await page.route("https://i.ytimg.com/**", (route) => route.fulfill({ status: 204 }));
    await signUpAndCreateRoom(page, "youtube");
    const input = page.getByRole("combobox", { name: /Search YouTube/ });
    const results = page.getByRole("listbox", { name: "YouTube results" });
    const hold = `resolve-${currentRunId}`;
    await setWorkerHold("resolve", hold);
    try {
      await input.fill("no matches");
      await expect(results.getByText(/No videos found/)).toBeVisible();
      await input.fill("party band");
      const first = results.getByRole("option", { name: /Track a by Party Band/ });
      await expect(first).toContainText("3:45");
      await input.press("Escape");
      await expect(results).toBeHidden();
      await input.click();
      await first.click();
      await expect(input).toHaveValue("");
      await expect(results).toBeHidden();
      const queue = page.getByRole("tabpanel", { name: /Queue/ });
      await expect(queue.getByRole("button", { name: "Reorder Track a" })).toBeVisible();

      await input.fill("party band");
      await expect(first).toBeVisible();
      await input.press("End");
      await input.press("Enter");
      await expect(input).toHaveValue("");
      await expect(queue.getByRole("button", { name: "Reorder Track b" })).toBeVisible();
      await page.reload();
      await expect(queue.getByRole("button", { name: "Reorder Track a" })).toBeVisible();
      await expect(queue.getByRole("button", { name: "Reorder Track b" })).toBeVisible();

      await input.fill("party band");
      await expect(first).toBeVisible();
      await input.fill(songUrl("link", { title: "Direct Link" }));
      await expect(results).toBeHidden();
      await input.press("Enter");
      await expect(input).toHaveValue("");
      await expect(queue.getByRole("listitem")).toHaveCount(3);
    } finally {
      await releaseWorkerHold(hold);
    }
    // The fake worker derives these titles from the actual URLs it receives.
    for (const title of ["YouTube partyroom-a", "YouTube partyroom-b", "Direct Link"]) {
      await expect(page.getByText(title, { exact: true }).first()).toBeVisible();
    }
  });
});

if (process.env.E2E_LIVEKIT === "1") {
  test.use({
    launchOptions: {
      args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"],
    },
  });
}

test.describe("Live vocals", () => {
  test.skip(process.env.E2E_LIVEKIT !== "1", "Requires the local LiveKit dev server");
  test("streams the mic, releases capture on mute, and enforces host-only access", async ({
    page,
    browser,
  }) => {
    await page.addInitScript(() => {
      // Tap the listener's output to verify decoded sound, even in a headless browser.
      AudioNode.prototype.connect = new Proxy(AudioNode.prototype.connect, {
        apply(connect, node, args) {
          if (args[0] instanceof AudioDestinationNode) {
            const analyser = node.context.createAnalyser();
            Reflect.apply(connect, node, [analyser]);
            const data = new Float32Array(analyser.fftSize);
            Object.defineProperty(window, "testOutput", {
              configurable: true,
              get() {
                analyser.getFloatTimeDomainData(data);
                return data.some((sample) => Math.abs(sample) > 0.001);
              },
            });
          }
          return Reflect.apply(connect, node, args);
        },
      });
    });
    const url = await signUpAndCreateRoom(page, "vocals");
    const guest = await browser.newPage();
    try {
      await guest.addInitScript(() => {
        const capture = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
        navigator.mediaDevices.getUserMedia = async (constraints) => {
          const stream = await capture(constraints);
          const [track] = stream.getAudioTracks();
          Object.defineProperty(window, "testMic", {
            configurable: true,
            get: () => track.readyState,
          });
          return stream;
        };
      });
      await guest.goto(url);
      const unmute = guest.getByRole("button", { name: "Unmute", exact: true });
      await expect(unmute).toBeVisible();
      await expect(page.getByRole("button", { name: "Unmute", exact: true })).toBeVisible();
      const micState = () => guest.evaluate(() => Reflect.get(window, "testMic"));
      expect(await micState()).toBeUndefined();
      await unmute.click();
      const mute = guest.getByRole("button", { name: "Mute", exact: true });
      await expect(mute).toBeVisible();
      expect(await micState()).toBe("live");
      const singer = page.getByText(/^(On mic|Singing) ·/);
      await expect(singer).toBeVisible();
      await guest.getByRole("button", { name: "Vocals", exact: true }).click();
      await guest.getByRole("checkbox", { name: "Reverb" }).check();
      await guest.getByRole("checkbox", { name: "Delay" }).check();
      await guest.keyboard.press("Escape");
      const audible = () => page.evaluate(() => Reflect.get(window, "testOutput"));
      await expect.poll(audible, { intervals: [50] }).toBe(true);
      await page.getByRole("button", { name: "Vocals", exact: true }).click();
      const volume = page.getByRole("slider", { name: /· volume/ });
      await volume.press("Home");
      await expect.poll(audible).toBe(false);
      expect(await micState()).toBe("live");
      await volume.press("End");
      await expect.poll(audible, { intervals: [50] }).toBe(true);
      await page.keyboard.press("Escape");
      await mute.click();
      await expect.poll(micState).toBe("ended");
      await expect(singer).toHaveCount(0);
      await expect.poll(audible).toBe(false);
      await unmute.click();
      await expect(singer).toBeVisible();
      await expect.poll(audible, { intervals: [50] }).toBe(true);
      await page.getByRole("button", { name: "Room settings" }).click();
      await page.getByRole("switch", { name: "Use microphone" }).click();
      await page.getByRole("button", { name: "Done" }).click();
      await expect(guest.getByText("Host mic only")).toBeVisible();
      await expect.poll(micState).toBe("ended");
      await expect(unmute).toHaveCount(0);
      await expect(singer).toHaveCount(0);
      await page.getByRole("button", { name: "Unmute", exact: true }).click();
      await expect(guest.getByText(/^(On mic|Singing) · Test Host vocals/)).toBeVisible();
    } finally {
      await guest.close();
    }
  });

  test("delivers simultaneous singers over UDP and TCP to each other and a listener", async ({
    page,
    browser,
  }) => {
    await observeAudio(page);
    const url = await signUpAndCreateRoom(page, "duet");
    const guest = await browser.newPage();
    const listener = await browser.newPage();
    try {
      await observeAudio(guest, true);
      await observeAudio(listener);
      await Promise.all([guest.goto(url), listener.goto(url)]);
      await Promise.all(
        [page, guest].map((singer) =>
          singer.getByRole("button", { name: "Unmute", exact: true }).click(),
        ),
      );
      await Promise.all([
        expectLiveAudio(page, "udp"),
        expectLiveAudio(guest, "tcp"),
        expectLiveAudio(listener, "udp", 2),
      ]);
      await listener.getByRole("button", { name: "Vocals", exact: true }).click();
      await expect(listener.getByRole("slider", { name: /· volume/ })).toHaveCount(2);
      await expect(listener.getByRole("button", { name: "Unmute", exact: true })).toBeVisible();
    } finally {
      await Promise.all([guest.close(), listener.close()]);
    }
  });
});
