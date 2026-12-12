import { mkdir } from "node:fs/promises";
import { expect, test, type Page } from "./fixtures.ts";

test("long archived conversation names stay clear of restore and delete actions", async ({ page }) => {
  await page.goto("/tests/archive-panel-usability.fixture.html?scenario=long");
  await expect(page.getByRole("button", { name: "Restore", exact: true })).toBeVisible();
  await capture(page, "long-title");
  const title = await page.locator(".archived-row-title > span").first().boundingBox();
  const actions = await page.locator(".archived-row-actions").boundingBox();
  expect(title!.x + title!.width).toBeLessThanOrEqual(actions!.x);
  expect(await page.locator("main").evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
});
test("archive filter fits a narrow editor", async ({ page }) => {
  await page.goto("/tests/archive-panel-usability.fixture.html?scenario=narrow");
  await expect(page.getByRole("searchbox")).toBeVisible();
  await capture(page, "narrow-filter");
  const field = await page.locator(".archived-filter").boundingBox();
  const panel = await page.locator(".archived-sessions-panel").boundingBox();
  expect(field!.x + field!.width).toBeLessThanOrEqual(panel!.x + panel!.width);
});
test("focused archive filter has a visible focus ring", async ({ page }) => {
  await page.goto("/tests/archive-panel-usability.fixture.html");
  await page.getByRole("searchbox").focus();
  await capture(page, "filter-focus");
  const ring = await page.locator(".archived-filter").evaluate((el) => ({ style: getComputedStyle(el).outlineStyle, width: getComputedStyle(el).outlineWidth }));
  expect(ring.style).not.toBe("none");
  expect(ring.width).not.toBe("0px");
});
test("clearing archive filter returns keyboard focus to the searchbox", async ({ page }) => {
  await page.goto("/tests/archive-panel-usability.fixture.html");
  const input = page.getByRole("searchbox");
  await input.fill("missing");
  const clear = page.getByRole("button", { name: "Clear filter", exact: true });
  await clear.focus();
  await clear.press("Enter");
  await capture(page, "clear-focus");
  await expect(input).toBeFocused();
  await expect(input).toHaveValue("");
});
test("restoring an archived row keeps a usable keyboard focus target", async ({ page }) => {
  await page.goto("/tests/archive-panel-usability.fixture.html");
  await page.getByRole("button", { name: "Restore", exact: true }).press("Enter");
  await expect(page.getByText("No archived conversations.", { exact: true })).toBeVisible();
  await capture(page, "restore-focus");
  await expect(page.getByRole("searchbox")).toBeFocused();
});
test("archive filter matches the displayed orphan workspace label", async ({ page }) => {
  await page.goto("/tests/archive-panel-usability.fixture.html");
  await expect(page.getByText("removed-workspace", { exact: true })).toBeVisible();
  await page.getByRole("searchbox").fill("removed-workspace");
  await capture(page, "orphan-workspace");
  await expect(page.getByRole("button", { name: "Restore", exact: true })).toBeVisible();
});
async function capture(page: Page, id: string) {
  const dir = process.env.ARCHIVE_EVIDENCE;
  if (dir) { await mkdir(dir, { recursive: true }); await page.screenshot({ path: `${dir}/${id}.png` }); }
}
