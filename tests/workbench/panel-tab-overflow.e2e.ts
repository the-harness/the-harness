import { expect, test, waitForWorkbench } from "./fixtures.ts";

test("overflowing panel tabs remain reachable with horizontal pointer scrolling", async ({ page }) => {
  test.setTimeout(90000);
  await page.setViewportSize({ width: 680, height: 640 });
  await page.goto("/");
  await waitForWorkbench(page);
  await page.evaluate(async () => (await import("/tests/panel-tab-overflow.fixture.ts")).install());
  const tabs = page.locator('[data-workbench-part="below"] [role="tablist"]');
  await expect(tabs).toBeVisible();
  const box = (await tabs.boundingBox())!;
  await page.mouse.move(box.x + 20, box.y + 15);
  await page.mouse.wheel(1200, 0);
  await page.waitForTimeout(200);
  if (process.env.DOCK_EVIDENCE) await page.screenshot({ path: process.env.DOCK_EVIDENCE });
  await expect.poll(() => tabs.evaluate((element) => element.scrollLeft)).toBeGreaterThan(0);
  await tabs.getByRole("tab", { name: "Diagnostics 7", exact: true }).click();
  await expect(page.getByText("Diagnostics 7 content", { exact: true })).toBeVisible();
});

test("opening a panel reveals its selected tab in an overflowing header", async ({ page }) => {
  test.setTimeout(90000);
  await page.setViewportSize({ width: 680, height: 640 });
  await page.goto("/");
  await waitForWorkbench(page);
  await page.evaluate(async () => (await import("/tests/panel-tab-overflow.fixture.ts")).install());
  const tabs = page.locator('[data-workbench-part="below"] [role="tablist"]');
  await expect(tabs).toBeVisible();
  await page.evaluate(async () => (await import("/tests/panel-tab-overflow.fixture.ts")).activateLast());
  const selected = tabs.getByRole("tab", { name: "Diagnostics 7", exact: true });
  await expect(selected).toHaveAttribute("aria-selected", "true");
  if (process.env.DOCK_REVEAL_EVIDENCE) await page.screenshot({ path: process.env.DOCK_REVEAL_EVIDENCE });
  await expect.poll(async () => {
    const strip = (await tabs.boundingBox())!;
    const item = (await selected.boundingBox())!;
    return item.x >= strip.x && item.x + item.width <= strip.x + strip.width + 1;
  }).toBe(true);
});
