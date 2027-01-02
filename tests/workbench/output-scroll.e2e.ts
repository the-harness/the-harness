import { expect, test } from "./fixtures.ts";

test.use({ webServerFromWorkspaceRoot: true });
test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 420 });
  await page.goto("/tests/mount.html?entry=/tests/output-scroll.fixture.ts");
  await expect(page.getByLabel("Output content")).toContainText("Build line 100");
});

test("output follows appended text while reading the latest line", async ({ page }) => {
  const log = page.getByLabel("Output content");
  await log.evaluate((element) => { element.scrollTop = element.scrollHeight; });
  await page.evaluate(async () => (await import("/tests/output-scroll.fixture.ts")).appendBuild());
  await expect(log).toContainText("Latest build result: SUCCESS");
  await expect.poll(() => log.evaluate((element) => element.scrollHeight - element.clientHeight - element.scrollTop)).toBeLessThan(2);
  await log.evaluate((element) => { element.scrollTop = 200; });
  await page.evaluate(async () => (await import("/tests/output-scroll.fixture.ts")).appendBuild());
  await expect.poll(() => log.evaluate((element) => element.scrollTop)).toBe(200);
});

test("output restores each channel's own reading position", async ({ page }) => {
  const log = page.getByLabel("Output content");
  const picker = page.getByRole("combobox", { name: "Output Channel" });
  await log.evaluate((element) => { element.scrollTop = 200; });
  await picker.selectOption({ label: "Deploy" });
  await log.evaluate((element) => { element.scrollTop = 700; });
  await picker.selectOption({ label: "Build" });
  await expect(log).toContainText("Build line 100");
  await expect.poll(() => log.evaluate((element) => element.scrollTop)).toBe(200);
});
