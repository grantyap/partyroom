import { expect, test, type Page } from "@playwright/test";

async function chooseAppearance(page: Page, name: "Light" | "Dark" | "System") {
  await page.getByRole("button", { name: "Appearance" }).click();
  await page.getByRole("menuitemradio", { name }).click();
}

test("appearance follows the device and remembers an override through sign-up and reload", async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: "dark" });
  await page.goto("/", { waitUntil: "networkidle" });
  const html = page.locator("html");
  await expect(html).toHaveCSS("color-scheme", "dark");
  await chooseAppearance(page, "Light");
  await expect(html).toHaveCSS("color-scheme", "light");
  await page.getByRole("link", { name: "Start singing" }).click();
  await page.getByLabel("Full Name", { exact: true }).fill("Theme Tester");
  await page.getByLabel("Email", { exact: true }).fill(`appearance-${Date.now()}@partyroom.test`);
  await page.getByLabel("Password", { exact: true }).fill("partyroom-test-password");
  await page.getByLabel("Confirm Password", { exact: true }).fill("partyroom-test-password");
  await page.getByRole("button", { name: /create account/i }).click();
  await expect(page).toHaveURL(/\/app$/);
  await page.reload();
  await page.getByRole("button", { name: "Create room" }).waitFor();
  await expect(html).toHaveCSS("color-scheme", "light");
  await chooseAppearance(page, "System");
  await expect(html).toHaveCSS("color-scheme", "dark");
  await page.emulateMedia({ colorScheme: "light" });
  await expect(html).toHaveCSS("color-scheme", "light");
  await chooseAppearance(page, "Dark");
  await page.getByRole("button", { name: "Create room" }).click();
  await expect(page.getByRole("tab", { name: "Lyrics" })).toBeVisible();
  await expect(html).toHaveClass(/dark/);
});

test("the room preview works on a narrow phone without an account", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto("/", { waitUntil: "networkidle" });
  await page.getByRole("button", { name: "Invite Alex" }).click();
  await expect(page.getByText(/Alex joined/)).toBeVisible();
  await page.getByRole("button", { name: "Play lyric preview" }).click();
  await expect(page.locator("[data-lyric-word=complete]")).toHaveCount(6);
  await page.getByRole("button", { name: "Queue an encore" }).click();
  await expect(page.getByText("One More Summer")).toBeVisible();
  await page.getByRole("button", { name: "Play One More Summer" }).click();
  await page.getByRole("tab", { name: "Lyrics" }).click();
  await expect(page.getByRole("tabpanel")).toContainText("Save me one more summer night");
  await page.getByRole("button", { name: "Next song" }).click();
  await expect(page.getByRole("tabpanel")).toContainText("We light up the city tonight");
  await page.getByRole("button", { name: "Pause lyric preview" }).click();
  await page.getByRole("slider", { name: "Song position" }).press("End");
  await expect(page.locator("[data-lyric-word=complete]")).toHaveCount(6);
  await page.getByRole("tab", { name: "Chat" }).click();
  await page.getByLabel("Preview chat message").fill("I'll sing!");
  await page.getByRole("button", { name: "Send" }).click();
  await expect(page.getByText("I'll sing!")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
});
