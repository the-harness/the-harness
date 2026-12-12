import { mkdirSync } from "node:fs";
import { expect, test, waitForWorkbench, type Page } from "./fixtures.ts";

const stage = process.env.LAYOUT_WINDOW_STAGE ?? "after";
const output = new URL("../../temp/artifacts/layout-windows/", import.meta.url).pathname;
mkdirSync(output, { recursive: true });
test.setTimeout(90_000);

async function openSettingsEditor(page: Page) {
  await page.keyboard.press("ControlOrMeta+,");
  await page.getByRole("button", { name: "Open Settings in Editor", exact: true }).click({ force: true });
  await expect(page.getByRole("tab", { name: "Settings", exact: true })).toBeVisible();
}

test("page hide flushes a recent editor layout before reload", async ({ page }) => {
  await page.clock.install();
  await page.goto("/");
  await waitForWorkbench(page);
  await page.clock.runFor(500);
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 100));
  await openSettingsEditor(page);
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pagehide")));
  await page.reload();
  await page.clock.resume();
  await waitForWorkbench(page);
  await page.screenshot({ path: `${output}recent-layout-${stage}.png`, animations: "disabled" });
  await expect(page.getByRole("tab", { name: "Settings", exact: true })).toBeVisible();
});

test("an unchanged window preserves the layout saved by a peer on page hide", async ({ page, context }) => {
  await page.goto("/");
  await waitForWorkbench(page);
  await page.waitForTimeout(350);
  const peer = await context.newPage();
  try {
    await peer.goto("/");
    await waitForWorkbench(peer);
    await openSettingsEditor(peer);
    await expect.poll(() => peer.evaluate(() =>
      JSON.parse(localStorage.getItem("harness.layout.v2") ?? "{}").editor?.panels?.settings?.id,
    )).toBe("settings");
    await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pagehide")));
    await page.reload();
    await waitForWorkbench(page);
    await expect(page.getByRole("tab", { name: "Settings", exact: true })).toBeVisible();
  } finally {
    await peer.close();
  }
});

test("window blur clears a passive sash hover highlight", async ({ page }) => {
  await page.goto("/");
  await waitForWorkbench(page);
  const sash = page.locator(".dv-sash").first();
  await expect(sash).toBeVisible();
  const bounds = (await sash.boundingBox())!;
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + 150);
  await expect(sash).toHaveClass(/dv-sash-hover/);
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  await page.screenshot({ path: `${output}sash-blur-${stage}.png`, animations: "disabled" });
  await expect(sash).not.toHaveClass(/dv-sash-hover/);
  await expect(sash).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
});

test("window blur cancels a pending sash hover timer", async ({ page }) => {
  await page.goto("/");
  await waitForWorkbench(page);
  const sash = page.locator(".dv-sash").first();
  await expect(sash).toBeVisible();
  const bounds = (await sash.boundingBox())!;
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + 150);
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  await page.waitForTimeout(400);
  await expect(sash).not.toHaveClass(/dv-sash-hover/);
});

test("window blur ends sash dragging and releases its cursor", async ({ page }) => {
  await page.goto("/");
  await waitForWorkbench(page);
  const sash = page.locator(".dv-sash").first();
  await expect(sash).toBeVisible();
  const bounds = (await sash.boundingBox())!;
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + 150);
  await page.mouse.down();
  await expect(sash).toHaveClass(/dv-sash-active/);
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  await expect(sash).not.toHaveClass(/dv-sash-active|dv-sash-hover/);
  await expect(page.locator(".dock-container")).not.toHaveClass(/dv-sash-dragging/);
  await expect.poll(() => page.evaluate(() => getComputedStyle(document.body).cursor)).toBe("auto");
  await page.mouse.up();
});
