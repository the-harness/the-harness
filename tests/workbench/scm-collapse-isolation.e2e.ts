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
  await expect(first.getByRole("button", { name: "Changes 1" })).toHaveAttribute("aria-expanded", "true");
  await first.getByRole("button", { name: "Changes 1" }).click();
  if (process.env.HARNESS_EVIDENCE_DIR) await page.screenshot({ path: process.env.HARNESS_EVIDENCE_DIR + "/scm-collapse.png" });
  await expect(first.getByRole("button", { name: "Changes 1" })).toHaveAttribute("aria-expanded", "false");
  await expect(second.getByRole("button", { name: "Changes 1" })).toHaveAttribute("aria-expanded", "true");
  await expect(second.getByRole("button", { name: /second.txt/ })).toBeVisible();
});
