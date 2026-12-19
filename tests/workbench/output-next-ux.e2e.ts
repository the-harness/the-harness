import { mkdirSync } from "node:fs";
import { expect, test, type Page } from "./fixtures.ts";

test.use({ webServerFromWorkspaceRoot: true });
const evidence = process.env.HARNESS_NEXT_TERMINAL_EVIDENCE;
async function capture(page: Page, name: string) {
  if (!evidence) return;
  mkdirSync(evidence, { recursive: true });
  await page.screenshot({ path: `${evidence}/${name}.png`, animations: "disabled" });
}

test("Output retains a selection when more text is appended to its current line", async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 420 });
  await page.goto("/tests/output-next-ux.fixture.html");
  const log = page.getByLabel("Output content");
  await expect(log).toContainText("Build line 100");
  const line = await log.locator("span").last().boundingBox();
  await page.mouse.move(line!.x, line!.y + line!.height / 2);
  await page.mouse.down();
  await page.mouse.move(line!.x + line!.width + 1, line!.y + line!.height / 2, { steps: 12 });
  await page.mouse.up();
  expect(await page.evaluate(() => getSelection()?.toString())).toBe("Build line 100");
  await page.evaluate(async () => (await import("/tests/output-next-ux.fixture.ts")).append(" — complete"));
  await capture(page, "output-inline-selection");
  expect(await page.evaluate(() => getSelection()?.toString())).toBe("Build line 100");
});

test("Output continues following the latest line after the panel is shortened", async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 620 });
  await page.goto("/tests/output-next-ux.fixture.html");
  const log = page.getByLabel("Output content");
  await expect(log).toContainText("Build line 100");
  await expect.poll(() => log.evaluate((element) => element.scrollHeight - element.clientHeight - element.scrollTop)).toBeLessThan(2);
  await page.setViewportSize({ width: 900, height: 320 });
  await page.waitForTimeout(150);
  await capture(page, "output-follow-resize");
  await expect.poll(() => log.evaluate((element) => element.scrollHeight - element.clientHeight - element.scrollTop)).toBeLessThan(2);
  await log.evaluate((element) => element.scrollTop = 120);
  await page.setViewportSize({ width: 900, height: 420 });
  await expect.poll(() => log.evaluate((element) => element.scrollTop)).toBe(120);
});
