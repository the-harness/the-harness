import { mkdir } from "node:fs/promises";
import { expect, test, waitForWorkbench } from "./fixtures.ts";

test.use({ browserName: "webkit", hasTouch: true, viewport: { width: 390, height: 844 } });

test("conversation actions are visible and tappable before focusing a result", async ({ page }) => {
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await waitForWorkbench(page);
  await page.evaluate(async () => (await import("/tests/session-search-accessibility.fixture.ts")).showSearchResults());
  const row = page.getByRole("button", { name: "search conversation history", exact: true });
  await expect(row).toBeVisible();
  expect(await page.evaluate(() => matchMedia("(hover: none)").matches)).toBe(true);
  const folder = process.env.SESSION_SEARCH_EVIDENCE;
  if (folder) {
    await mkdir(folder, { recursive: true });
    await page.screenshot({ path: `${folder}/search-touch-390.png` });
  }
  const open = page.getByRole("button", { name: "Open Conversation", exact: true });
  const dismiss = page.getByRole("button", { name: "Dismiss", exact: true });
  await expect(open).toBeVisible();
  await expect(dismiss).toBeVisible();
  await expect(row).not.toBeFocused();
  expect((await row.boundingBox())!.width).toBeGreaterThan(100);
  await open.tap();
  await expect.poll(() => page.evaluate(async () => (await import("/tests/session-search-accessibility.fixture.ts")).primaryTarget())).toEqual({ kind: "session", id: "keyboard-search-result" });
  await page.evaluate(async () => (await import("/tests/session-search-accessibility.fixture.ts")).showSearchResults());
  await dismiss.tap();
  await expect(row).toHaveCount(0);
});
