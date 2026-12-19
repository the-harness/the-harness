import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { expect, test, type Page } from "./fixtures.ts";

async function evidence(page: Page, name: string) {
  if (!process.env.HARNESS_PALETTE_EVIDENCE) return;
  const directory = join(import.meta.dirname, "../../temp/artifacts/palette-focus");
  await mkdir(directory, { recursive: true });
  await page.screenshot({ path: join(directory, `${name}-${process.env.HARNESS_PALETTE_EVIDENCE}.png`) });
}

test.beforeEach(async ({ page }) => {
  await page.route("**/palette-focus-fixture", route =>
    route.fulfill({ contentType: "text/html", body: '<!doctype html><div id="app"></div>' }),
  );
  await page.goto("/palette-focus-fixture");
  await page.evaluate(() => import("/tests/command-palette-focus.fixture.ts"));
});

test("Tab preserves the command palette combobox navigation and selected command", async ({ page }) => {
  const opener = page.getByRole("button", { name: "Open palette", exact: true });
  await opener.click();
  const input = page.getByRole("combobox");
  await input.press("ArrowDown");
  const second = page.getByRole("option", { name: "Show Conversations", exact: true });
  await expect(second).toHaveAttribute("aria-selected", "true");
  await input.press("Tab");
  await evidence(page, "tab");
  await expect(input).toBeFocused();
  await expect(second).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Shift+Tab");
  await expect(input).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(page.getByRole("option").nth(2)).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("Enter");
  await expect(page.getByLabel("Invoked command")).toHaveText("show");
  await expect(opener).toBeFocused();
  await opener.click();
  await page.getByRole("option").first().click();
  await expect(page.getByLabel("Invoked command")).toHaveText("new");
  await expect(opener).toBeFocused();
});

test("command palette preserves complete shortcut chords on a 320px viewport", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await page.getByRole("button", { name: "Open palette", exact: true }).click();
  await page.getByRole("combobox").fill("Keyboard");
  const option = page.getByRole("option");
  const shortcut = option.locator(".command-keybinding");
  await expect(shortcut).toHaveText("⌘K⌘S");
  await evidence(page, "narrow");
  const bounds = await option.boundingBox();
  const keys = await shortcut.boundingBox();
  expect(keys!.x).toBeGreaterThanOrEqual(bounds!.x);
  expect(keys!.x + keys!.width).toBeLessThanOrEqual(bounds!.x + bounds!.width);
  const label = option.locator(".command-label");
  expect(await label.evaluate(element => element.scrollWidth > element.clientWidth)).toBe(true);
});
