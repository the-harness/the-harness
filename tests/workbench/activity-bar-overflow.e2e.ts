import { expect, primaryActivityBar, test, waitForWorkbench } from "./fixtures.ts";

test("short workbench preserves activity targets and keeps Manage reachable", async ({ page }) => {
  await page.setViewportSize({ width: 844, height: 170 });
  await page.goto("/");
  await waitForWorkbench(page);
  const bar = primaryActivityBar(page);
  await page.addStyleTag({ content: ".activity-bar:not(.horizontal) { scrollbar-gutter: stable; }" });
  if (process.env.SHELL_EVIDENCE) await page.screenshot({ path: process.env.SHELL_EVIDENCE });
  const buttons = bar.getByRole("button");
  await expect.poll(async () => {
    const heights = await buttons.evaluateAll((items) => items.map((item) => item.getBoundingClientRect().height));
    return heights.length ? Math.min(...heights) : 0;
  }).toBeGreaterThanOrEqual(44);
  await expect.poll(() => bar.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  const manage = bar.getByRole("button", { name: "Manage", exact: true });
  await manage.scrollIntoViewIfNeeded();
  await expect(manage).toBeInViewport({ ratio: 1 });
  if (process.env.SHELL_EVIDENCE) await page.screenshot({ path: process.env.SHELL_EVIDENCE });
  await manage.click();
  await expect(page.getByRole("menuitem", { name: "Settings", exact: true })).toBeVisible();
});
