import { expect, test } from "./fixtures.ts";

for (const target of ["pending", "queue"] as const) {
  test(`keeps the preset compact with ${target} input and no transcript`, async ({ page }) => {
    await page.route("**/chat-preset-queue-fixture", (route) => route.fulfill({
      contentType: "text/html",
      body: '<!doctype html><div id="app"></div>',
    }));
    await page.goto("/chat-preset-queue-fixture");
    await page.evaluate(async (target) =>
      (await import("/tests/chat-queue-drag-ownership.fixture.ts")).mountChat(target, true), target,
    );

    const queue = page.getByRole("region", { name: "Queued messages", exact: true });
    const selector = page.getByRole("button", { name: "Select agent preset", exact: true });
    const preset = page.getByRole("button", { name: "Agent preset: Pi Coding Agent", exact: true });
    await expect(queue).toBeVisible();
    await expect(page.locator(".chat-row")).toHaveCount(0);
    await expect(selector).toHaveCount(0);
    await expect(preset).toBeVisible();
    await preset.click();
    await expect(page.getByRole("dialog", { name: "Agent preset: Pi Coding Agent", exact: true })).toBeVisible();
    await expect(page.getByRole("menu", { name: "Agent presets", exact: true })).toHaveCount(0);
    await page.keyboard.press("Escape");

    const label = target === "pending" ? "Remove pending input 1" : "Remove queued message 1";
    await queue.locator(".pending-item").first().hover();
    await page.getByRole("button", { name: label, exact: true }).click();
    await expect(preset).toBeVisible();
    await expect(selector).toHaveCount(0);
    await queue.locator(".pending-item").first().hover();
    await page.getByRole("button", { name: label, exact: true }).click();
    await expect(queue).toHaveCount(0);
    await expect(preset).toBeVisible();
    await expect(selector).toHaveCount(0);
  });
}
