import { mkdirSync } from "node:fs";
import { expect, test, waitForWorkbench } from "./fixtures.ts";

const output = new URL("../../temp/artifacts/live-contribution-dec09/", import.meta.url).pathname;
mkdirSync(output, { recursive: true });
const stage = process.env.LIVE_CONTRIBUTION_STAGE ?? "after";
test.setTimeout(90_000);

test("replacing a workbench contribution closes panels no current registration declares", async ({ page }) => {
  await page.goto("/");
  await waitForWorkbench(page);
  const fixture = await page.evaluateHandle(async () =>
    (await import("/tests/workbench-live-contribution.fixture.ts")).openContributedPanels(),
  );
  try {
    const stable = page.getByRole("tab", { name: "Stable panel", exact: true });
    const revived = page.getByRole("tab", { name: "Revived panel", exact: true });
    const retired = page.getByRole("tab", { name: "Retired panel", exact: true });
    await expect(page.getByText("Retired from original", { exact: true })).toBeVisible();
    await expect(page.getByText("Retired view from original", { exact: true })).toBeVisible();
    const previousStable = await stable.elementHandle();
    const previousRevived = await revived.elementHandle();
    const previousRetired = await retired.elementHandle();

    await fixture.evaluate((scenario) => scenario.replace());
    await page.screenshot({ path: `${output}replacement-${stage}.png`, animations: "disabled" });
    await expect(retired).toHaveCount(0);
    await expect(page.getByRole("tab", { name: "Retired view", exact: true })).toHaveCount(0);
    expect(await stable.evaluate((tab, previous) => tab === previous, previousStable)).toBe(true);
    expect(await revived.evaluate((tab, previous) => tab === previous, previousRevived)).toBe(true);
    await stable.click();
    await expect(page.getByText("Stable from replacement", { exact: true })).toBeVisible();
    await revived.click();
    await expect(page.getByText("Revived from replacement", { exact: true })).toBeVisible();

    await fixture.evaluate((scenario) => scenario.restoreRetiredPanel());
    await expect(stable).toHaveCount(0);
    await expect(revived).toHaveCount(0);
    await expect(retired).toBeVisible();
    expect(await retired.evaluate((tab, previous) => tab === previous, previousRetired)).toBe(false);
    await expect(page.getByText("Retired from restored contribution", { exact: true })).toBeVisible();
  } finally {
    await fixture.evaluate((scenario) => scenario.dispose());
  }
});

test("removing a contributed view hides it while preserving its open state when registered again", async ({ page }) => {
  await page.goto("/");
  await waitForWorkbench(page);
  const fixture = await page.evaluateHandle(async () =>
    (await import("/tests/workbench-live-contribution.fixture.ts")).openTemporaryView(),
  );
  try {
    await expect(page.getByText("Temporary output content", { exact: true })).toBeVisible();
    await fixture.evaluate((scenario) => scenario.remove());
    await expect(page.getByRole("tab", { name: "Temporary output", exact: true })).toHaveCount(0);
    await expect(page.getByText("Temporary output content", { exact: true })).toHaveCount(0);
    await fixture.evaluate((scenario) => scenario.registerAgain());
    await page.screenshot({ path: `${output}removed-view-${stage}.png`, animations: "disabled" });
    await expect(page.getByText("Temporary output content", { exact: true })).toBeVisible();
    expect(await fixture.evaluate((scenario) => scenario.state())).toContain("temporary-contributed-view");
  } finally {
    await fixture.evaluate((scenario) => scenario.dispose());
  }
});
