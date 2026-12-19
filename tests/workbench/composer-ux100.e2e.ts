import { mkdirSync } from "node:fs";
import { expect, test, type Page } from "./fixtures.ts";
const evidence = process.env.COMPOSER_UX100_EVIDENCE;
async function capture(page: Page, name: string) {
  if (!evidence) return;
  mkdirSync(evidence, { recursive: true });
  await page.screenshot({ path: `${evidence}/${name}.png` });
}
async function fixture(page: Page, method: "longMode" | "invalidDefault" | "switchSession" | "switchPreset" | "addQueue" | "queueTexts" | "deferProviderNames" | "refreshProviderNames" | "providerRequestCount" | "resolveNewProviderNames" | "resolveOldProviderNames") {
  return page.evaluate(async method => (await import("/tests/composer-ux100.fixture.ts"))[method](), method);
}
async function open(page: Page, mode = "composer") {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(`/tests/composer-ux100.fixture.html?mode=${mode}`, { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("button", { name: mode === "models" ? "Select model" : "Select agent mode", exact: true })).toBeVisible();
}
test("model search finds the displayed configured provider name", async ({ page }) => {
  await open(page, "models");
  await page.getByRole("button", { name: "Select model", exact: true }).click();
  await expect(page.getByRole("tab", { name: "Research Lab", exact: true })).toBeVisible();
  await page.getByRole("searchbox", { name: "Search models" }).fill("Research Lab");
  await capture(page, "provider-display-search");
  await expect(page.getByRole("treeitem", { name: "Model Alpha", exact: true })).toBeVisible();
  await expect(page.getByRole("treeitem", { name: "Model Beta", exact: true })).toHaveCount(0);
});
test("a long ACP mode name keeps composer actions within the input", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await open(page); await fixture(page, "longMode");
  const form = page.locator(".composer");
  await capture(page, "mode-long-name");
  expect(await form.evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0);
  const bounds = await form.boundingBox();
  const action = await page.getByRole("button", { name: "Attach images", exact: true }).boundingBox();
  expect(action!.x + action!.width).toBeLessThanOrEqual(bounds!.x + bounds!.width);
});
for (const change of ["switchSession", "switchPreset"] as const) {
  test(`ACP mode popup closes after ${change} without moving new input focus`, async ({ page }) => {
    await open(page);
    await page.getByRole("button", { name: "Select agent mode", exact: true }).click();
    await expect(page.getByRole("menuitemradio", { name: /Plan/ })).toBeVisible();
    await fixture(page, change);
    await capture(page, `mode-${change}`);
    await expect(page.getByRole("menuitemradio")).toHaveCount(0);
    await expect(page.getByRole("textbox", { name: "Message Harness", exact: true })).toBeFocused();
  });
}
test("an unavailable ACP default mode falls back to the first available mode", async ({ page }) => {
  await open(page); await fixture(page, "invalidDefault");
  await capture(page, "mode-invalid-default");
  await expect(page.getByRole("button", { name: "Select agent mode", exact: true })).toHaveText("Code");
  await page.getByRole("button", { name: "Select agent mode", exact: true }).click();
  await expect(page.getByRole("menuitemradio", { name: "Code", exact: true })).toHaveAttribute("aria-checked", "true");
});
test("long slash command names and hints fit a narrow composer", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 }); await open(page);
  await page.getByRole("textbox", { name: "Message Harness", exact: true }).fill("/");
  const menu = page.getByRole("listbox", { name: "Slash commands", exact: true });
  await capture(page, "slash-long-name");
  expect(await menu.evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0);
});
test("Escape cancels a queued message pointer reorder", async ({ page }) => {
  await open(page); await fixture(page, "addQueue");
  const grips = page.locator(".pending-grip");
  const first = await grips.first().boundingBox(); const last = await grips.last().boundingBox();
  await page.mouse.move(first!.x + first!.width / 2, first!.y + first!.height / 2); await page.mouse.down();
  await page.mouse.move(last!.x + last!.width / 2, last!.y + last!.height / 2, { steps: 3 });
  await page.keyboard.press("Escape"); await capture(page, "queue-drag-escape"); await page.mouse.up();
  expect(await fixture(page, "queueTexts")).toEqual(["First queued message", "Second queued message", "Third queued message"]);
  await expect(page.locator(".pending-queue-list")).not.toHaveClass(/is-dragging/);
});
test("older provider name reads cannot replace newer displayed names", async ({ page }) => {
  await open(page, "models");
  await page.getByRole("button", { name: "Select model", exact: true }).click();
  await expect(page.getByRole("tab", { name: "Research Lab", exact: true })).toBeVisible();
  await fixture(page, "deferProviderNames");
  await expect.poll(() => fixture(page, "providerRequestCount")).toBe(1);
  await fixture(page, "refreshProviderNames");
  await expect.poll(() => fixture(page, "providerRequestCount")).toBe(2);
  await fixture(page, "resolveNewProviderNames");
  await expect(page.getByRole("tab", { name: "Latest Research Lab", exact: true })).toBeVisible();
  await fixture(page, "resolveOldProviderNames");
  await page.waitForTimeout(50);
  await capture(page, "provider-name-read-order");
  await expect(page.getByRole("tab", { name: "Latest Research Lab", exact: true })).toBeVisible();
});
test("slash suggestions expose the active keyboard choice to assistive technology", async ({ page }) => {
  await open(page);
  const input = page.getByRole("textbox", { name: "Message Harness", exact: true });
  await input.fill("/");
  const menu = page.getByRole("listbox", { name: "Slash commands", exact: true });
  await expect(menu).toBeVisible();
  await capture(page, "slash-active-descendant");
  const menuId = await menu.getAttribute("id");
  expect(menuId).toBeTruthy();
  await expect(input).toHaveAttribute("aria-controls", menuId!);
  const activeId = await input.getAttribute("aria-activedescendant");
  expect(activeId).toBeTruthy();
  await expect(page.locator(`[id="${activeId}"]`)).toHaveAttribute("aria-selected", "true");
  await input.press("ArrowDown");
  await expect(input).not.toHaveAttribute("aria-activedescendant", activeId!);
  const nextId = await input.getAttribute("aria-activedescendant");
  await expect(page.locator(`[id="${nextId}"]`)).toHaveAttribute("aria-selected", "true");
  await expect(input).toBeFocused();
  await input.press("Escape");
  await expect(input).not.toHaveAttribute("aria-activedescendant");
});
