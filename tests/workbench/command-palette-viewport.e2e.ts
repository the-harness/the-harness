import { expect, test } from "./fixtures.ts";

test("command palette keeps its filter and keyboard selection visible in a short viewport", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 720, height: 260 });
  await page.goto("/");
  await page.getByRole("button", { name: "Open command palette", exact: true }).click();
  const input = page.getByRole("combobox", { name: "Search commands", exact: true });
  await expect(input).toBeFocused();
  await expect(page.getByRole("option").nth(15)).toBeAttached();
  for (let index = 0; index < 15; index++) await input.press("ArrowDown");
  await page.screenshot({ path: testInfo.outputPath("short-viewport.png") });
  const dialog = await page.getByRole("dialog", { name: "Quick Access", exact: true }).boundingBox();
  expect(dialog).not.toBeNull();
  expect(dialog!.y).toBeGreaterThanOrEqual(0);
  expect(dialog!.y + dialog!.height).toBeLessThanOrEqual(260);
  await expect(page.getByRole("option", { selected: true })).toBeInViewport();
  await expect(input).toBeInViewport();
  await expect(input).toBeFocused();
  await input.press("Escape");
  await expect(page.getByRole("button", { name: "Open command palette", exact: true })).toBeFocused();
});
