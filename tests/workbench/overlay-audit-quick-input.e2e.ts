import { expect, test } from "./fixtures.ts";
import { mkdirSync } from "node:fs";
const capture = process.env.OVERLAY_CAPTURE;
test.setTimeout(120_000);
test.beforeEach(async ({ page }) => {
  await page.route("**/overlay-audit", route => route.fulfill({ contentType: "text/html", body: '<!doctype html><div id="app"></div>' }));
  await page.goto("/overlay-audit");
  await page.evaluate(async () => (await import("/tests/overlay-audit.fixture.ts")).mount());
});
test("long input prompts remain readable by scrolling inside a short viewport", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 350 });
  await page.getByRole("button", { name: "Open long input" }).click();
  const message = page.locator(".quick-input-message");
  const field = await page.getByRole("textbox", { name: "Long prompt" }).boundingBox();
  await page.mouse.move(field!.x + 10, field!.y + field!.height + 10);
  await page.mouse.wheel(0, 100000);
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  if (capture) { mkdirSync(capture, { recursive: true }); await page.screenshot({ path: `${capture}/long-input.png` }); }
  const readable = await message.evaluate(element => {
    let parent: HTMLElement | null = element.parentElement;
    while (parent && parent.scrollHeight <= parent.clientHeight) parent = parent.parentElement;
    if (!parent || !["auto", "scroll"].includes(getComputedStyle(parent).overflowY)) return false;
    return parent.scrollTop > 0;
  });
  expect(readable).toBe(true);
});

test("the quick pick select-all checkbox is reachable by keyboard", async ({ page }) => {
  await page.getByRole("button", { name: "Open multiple" }).click();
  await page.getByRole("combobox").press("Shift+Tab");
  if (capture) { mkdirSync(capture, { recursive: true }); await page.screenshot({ path: `${capture}/select-all-keyboard.png` }); }
  await expect(page.getByRole("checkbox", { name: "Toggle all checkboxes" })).toBeFocused();
  await page.keyboard.press("Space");
  await expect(page.getByRole("checkbox", { name: "Alpha", exact: true })).toBeChecked();
  await expect(page.getByRole("checkbox", { name: "Beta", exact: true })).toBeChecked();
});


test("empty quick pick groups do not masquerade as selectable results", async ({ page }) => {
  await page.evaluate(async () => (await import("/tests/overlay-audit.fixture.ts")).showEmptyGroup());
  if (capture) { mkdirSync(capture, { recursive: true }); await page.screenshot({ path: `${capture}/empty-group.png` }); }
  await expect(page.getByRole("status").filter({ hasText: "No matching items" })).toBeVisible();
  await expect(page.getByRole("checkbox", { name: "Toggle all checkboxes" })).not.toBeChecked();
  await expect(page.getByRole("combobox")).toHaveAttribute("aria-expanded", "false");
});

test("a quick pick label uses free row width when it has no description", async ({ page }) => {
  await page.evaluate(async () => (await import("/tests/overlay-audit.fixture.ts")).showLongPick());
  if (capture) { mkdirSync(capture, { recursive: true }); await page.screenshot({ path: `${capture}/long-label-pick.png` }); }
  expect(await page.locator(".quick-input-label").evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
});
