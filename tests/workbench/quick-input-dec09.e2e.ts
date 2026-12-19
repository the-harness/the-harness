import { mkdirSync } from "node:fs";
import { expect, test, type Page } from "./fixtures.ts";

async function mount(page: Page, mode = "pick") {
  await page.route("**/quick-input-dec09", r => r.fulfill({ contentType: "text/html", body: '<!doctype html><div id="app"></div>' }));
  await page.goto("/quick-input-dec09");
  await page.evaluate(async mode => { const fixture = await import("/tests/quick-input-dec09.fixture.ts"); fixture.mount(); fixture.show(mode); }, mode);
}
async function capture(page: Page, id: string) {
  const dir = process.env.QUICK_DEC09_CAPTURE;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: `${dir}/${id}.png` });
}

test("quick pick Ctrl End and Ctrl Home reach the last and first options", async ({ page }) => {
  await mount(page);
  await page.getByRole("combobox").press("Control+End");
  await capture(page, "keyboard-boundary");
  await expect(page.getByRole("option").last()).toHaveClass(/active/);
  await page.getByRole("combobox").press("Control+Home");
  await expect(page.getByRole("option").first()).toHaveClass(/active/);
});

test("quick pick navigation from an item action returns keyboard ownership to the filter", async ({ page }) => {
  await mount(page);
  const action = page.getByRole("button", { name: "Remove candidate", exact: true }).first();
  await action.focus();
  await action.press("ArrowDown");
  await capture(page, "action-navigation");
  await expect(page.getByRole("option").nth(1)).toHaveClass(/active/);
  await expect(page.getByRole("combobox")).toBeFocused();
});

test("focusing a quick pick item action marks its owning row active", async ({ page }) => {
  await mount(page);
  await page.getByRole("button", { name: "Remove candidate", exact: true }).nth(4).focus();
  await capture(page, "action-owner-focus");
  await expect(page.getByRole("option").nth(4)).toHaveClass(/active/);
});

test("quick pick does not render orphaned group headings", async ({ page }) => {
  await mount(page, "groups");
  await capture(page, "orphaned-groups");
  await expect(page.getByRole("separator")).toHaveCount(1);
  await expect(page.getByRole("separator")).toHaveText("Candidates");
});

test("an empty busy quick pick shows loading instead of no matching items", async ({ page }) => {
  await mount(page, "busy");
  await capture(page, "busy-empty");
  await expect(page.getByRole("status")).toHaveText("Loading…");
});

test("quick pick results announce that live items are busy", async ({ page }) => {
  await mount(page);
  await page.evaluate(async () => (await import("/tests/quick-input-dec09.fixture.ts")).update({ busy: true }));
  await expect(page.getByRole("listbox")).toHaveAttribute("aria-busy", "true");
});

test("truncated quick pick labels descriptions and details expose their full text", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 500 });
  await mount(page, "long");
  await capture(page, "truncated-pick");
  for (const selector of [".quick-input-label", ".quick-input-desc:not(.quick-input-detail)", ".quick-input-detail"]) {
    const element = page.locator(selector);
    await expect(element).toHaveAttribute("title", (await element.textContent())!.trim());
  }
});

test("long menu shortcuts keep the action label visible without horizontal scrolling", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 500 });
  await mount(page, "menu");
  await page.getByRole("button", { name: "Candidate actions", exact: true }).click();
  const menu = page.getByRole("menu");
  await capture(page, "menu-long-shortcut");
  expect(await menu.evaluate(e => e.scrollWidth <= e.clientWidth)).toBe(true);
  expect(await menu.locator(".menu-item-label").evaluate(e => e.clientWidth)).toBeGreaterThan(50);
});

test("menu action labels expose their full text when shortcuts truncate the row", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 500 });
  await mount(page, "menu");
  await page.getByRole("button", { name: "Candidate actions", exact: true }).click();
  await expect(page.locator(".menu-item-label")).toHaveAttribute("title", "Open candidate");
});

test("long Quick Access shortcut chords preserve a readable command label", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 500 });
  await mount(page, "palette");
  await capture(page, "palette-long-shortcut");
  expect(await page.locator(".command-label").evaluate(e => e.clientWidth)).toBeGreaterThan(50);
  expect(await page.getByRole("option").evaluate(e => e.scrollWidth <= e.clientWidth)).toBe(true);
});

test("truncated Quick Access labels expose the full command title", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 500 });
  await mount(page, "palette");
  const label = page.locator(".command-label");
  await expect(label).toHaveAttribute("title", (await label.textContent())!.trim());
});
