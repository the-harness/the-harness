import { mkdirSync } from "node:fs";
import { expect, test } from "./fixtures.ts";

test.use({ webServerFromWorkspaceRoot: true });
const evidence = process.env.HARNESS_TERMINAL_EVIDENCE;
test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 420 });
  await page.goto("/tests/output-scroll.fixture.html");
  await expect(page.getByLabel("Output content")).toContainText("Build line 100");
});

test("output follows appended text while reading the latest line", async ({ page }) => {
  const log = page.getByLabel("Output content");
  await log.evaluate((element) => { element.scrollTop = element.scrollHeight; });
  await page.evaluate(async () => (await import("/tests/output-scroll.fixture.ts")).appendBuild());
  await expect(log).toContainText("Latest build result: SUCCESS");
  if (evidence) { mkdirSync(evidence, { recursive: true }); await page.screenshot({ path: `${evidence}/output-tail.png` }); }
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
  if (evidence) { mkdirSync(evidence, { recursive: true }); await page.screenshot({ path: `${evidence}/output-channel.png` }); }
  await expect.poll(() => log.evaluate((element) => element.scrollTop)).toBe(200);
});
