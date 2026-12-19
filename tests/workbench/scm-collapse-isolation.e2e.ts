import { expect, test, waitForWorkbench } from "./fixtures.ts";

test("SCM groups with colon-containing identifiers collapse independently", async ({ page }) => {
  await page.goto("/");
  await waitForWorkbench(page);
  await page.evaluate(async () => {
    const fixture = await import("/tests/scm-context-menus.fixture.ts");
    fixture.installCollidingGroupKeys();
  });
  const first = page.locator(".scm-provider").filter({ hasText: "First Repository" });
  const second = page.locator(".scm-provider").filter({ hasText: "Second Repository" });
  await expect(first.getByRole("treeitem", { name: /^Changes/ })).toHaveAttribute("aria-expanded", "true");
  await first.getByRole("treeitem", { name: /^Changes/ }).click();
  if (process.env.HARNESS_EVIDENCE_DIR) await page.screenshot({ path: process.env.HARNESS_EVIDENCE_DIR + "/scm-collapse.png" });
  await expect(first.getByRole("treeitem", { name: /^Changes/ })).toHaveAttribute("aria-expanded", "false");
  await expect(second.getByRole("treeitem", { name: /^Changes/ })).toHaveAttribute("aria-expanded", "true");
  await expect(second.getByRole("treeitem", { name: /second\.txt/ })).toBeVisible();
});
