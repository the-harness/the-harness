import { expect, test, type Page } from "./fixtures.ts";

test.use({ webServerFromWorkspaceRoot: true });

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 420 });
  await page.goto("/tests/mount.html?entry=/tests/output-hidden.fixture.ts");
  await expect(page.getByLabel("Output content")).toContainText("Build line 100");
});

async function appendWhileHidden(page: Page) {
  await page.getByRole("button", { name: "Hide Output" }).click();
  await expect(page.getByLabel("Output content")).toBeHidden();
  await page.evaluate(async () => (await import("/tests/output-hidden.fixture.ts")).append());
  await page.getByRole("button", { name: "Show Output" }).click();
  await expect(page.getByLabel("Output content")).toBeVisible();
  await page.waitForTimeout(100);
}

test("Output preserves historical reading position through hidden background appends", async ({ page }) => {
  const log = page.getByLabel("Output content");
  await log.evaluate((element) => { element.scrollTop = 200; });
  await page.waitForTimeout(100);
  await appendWhileHidden(page);
  await expect.poll(() => log.evaluate((element) => element.scrollTop)).toBe(200);
});

test("Output follows the latest line after background appends while hidden", async ({ page }) => {
  const log = page.getByLabel("Output content");
  await expect.poll(() => log.evaluate((element) => element.scrollHeight - element.clientHeight - element.scrollTop)).toBeLessThan(2);
  await appendWhileHidden(page);
  await expect.poll(() => log.evaluate((element) => element.scrollHeight - element.clientHeight - element.scrollTop)).toBeLessThan(2);
});

test("Output dismisses the previous channel's context menu when another channel is shown", async ({ page }) => {
  const log = page.getByLabel("Output content");
  await log.press("Shift+F10");
  const menu = page.getByRole("menu", { name: "Output actions" });
  await expect(menu).toBeVisible();
  await page.evaluate(async () => (await import("/tests/output-hidden.fixture.ts")).showDeploy());
  await expect(log).toContainText("Deploy result: READY");
  await expect(menu).toBeHidden();
});
