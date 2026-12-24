import { mkdir } from "node:fs/promises";
import { expect, test, type Page } from "./fixtures.ts";

test.setTimeout(90_000);
async function capture(page: Page, name: string) {
  const dir = process.env.WEB_UX_NEXT_SESSION_EVIDENCE;
  if (!dir) return;
  await mkdir(dir, { recursive: true });
  await page.screenshot({ path: `${dir}/${name}.png`, animations: "disabled" });
}
const search = "/tests/ux100-session-search.fixture.html";

test("search summary marks an unknown match total as a lower bound", async ({ page }) => {
  await page.goto(search);
  await expect(page.getByRole("searchbox")).toBeVisible();
  await capture(page, "search-lower-bound");
  await expect(page.locator(".search-summary")).toHaveText("2+ results in 2 conversations", { timeout: 1000 });
  await page.setViewportSize({ width: 390, height: 700 });
  await page.locator("main").evaluate((element) => { element.style.width = "calc(100vw - 24px)"; element.style.margin = "12px"; });
  await capture(page, "search-lower-bound-narrow");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.evaluate(() => (window as any).audit.exactCount());
  await expect(page.locator(".search-summary")).toHaveText("35 results in 1 conversation");
});

test("search completion counts are announced as status updates", async ({ page }) => {
  await page.goto(search);
  await expect(page.getByRole("searchbox")).toBeVisible();
  await capture(page, "search-result-status");
  await expect(page.locator(".search-summary")).toHaveAttribute("role", "status", { timeout: 1000 });
  await expect(page.locator(".search-summary")).toHaveAttribute("aria-live", "polite");
  await page.evaluate(() => (window as any).audit.search.clear());
  await expect(page.locator(".search-summary")).toBeAttached();
  await expect(page.locator(".search-summary")).toHaveText("");
  await page.evaluate(() => (window as any).audit.seed());
  await expect(page.getByRole("status")).toContainText("2 conversations");
});
