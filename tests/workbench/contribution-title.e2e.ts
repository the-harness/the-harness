import { expect, test, waitForWorkbench } from "./fixtures.ts";

test("a mounted workbench tab follows its current contribution title", async ({ page }) => {
  await page.goto("/");
  await waitForWorkbench(page);
  const primaryTab = page.locator(".dv-tab").filter({ has: page.locator('[data-primary-tab="true"]') });
  await expect(primaryTab).toBeVisible();
  const fixture = await page.evaluateHandle(async () =>
    (await import("/tests/workbench-contribution-title.fixture.ts")).openContributedReport(),
  );
  try {
    const tabId = await fixture.evaluate((scenario) => scenario.tabId);
    const report = page.locator(`.workbench-tab[data-tab-id="${tabId}"]`);
    await expect(report).toHaveAttribute("title", "Original report");
    await expect(page.getByText("Original report content", { exact: true })).toBeVisible();
    const originalTab = await report.elementHandle();
    const originalGroup = await report.evaluateHandle((element) => element.closest(".dv-groupview"));

    await primaryTab.click();
    await primaryTab.focus();
    await fixture.evaluate((scenario) => scenario.replace());

    await expect(primaryTab).toHaveAttribute("aria-selected", "true");
    await expect(primaryTab).toBeFocused();
    expect(await report.evaluate((element, prior) => element === prior, originalTab)).toBe(true);
    expect(
      await report.evaluate((element, prior) => element.closest(".dv-groupview") === prior, originalGroup),
    ).toBe(true);
    await report.click();
    await expect(page.getByText("Updated report content", { exact: true })).toBeVisible();
    if (process.env.HARNESS_TITLE_EVIDENCE) {
      const rect = await report.boundingBox();
      if (rect) {
        await page.screenshot({
          path: process.env.HARNESS_TITLE_EVIDENCE,
          clip: { x: rect.x, y: rect.y, width: 340, height: 115 },
          animations: "disabled",
        });
      }
    }
    await expect(report).toHaveAttribute("title", "Updated report");
    await expect(report.getByRole("button", { name: "Close Updated report" })).toBeVisible();
  } finally {
    await fixture.evaluate((scenario) => scenario.dispose());
  }
});
