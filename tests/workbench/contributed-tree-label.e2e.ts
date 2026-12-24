import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test } from "./fixtures.ts";

test.setTimeout(120_000);

test("long contributed tree labels leave room for the twistie and description", async ({ page }) => {
  await page.goto("/tests/contributed-tree-label.fixture.html");
  const row = page.locator(".vc-tree-row");
  await expect(row).toBeVisible();
  const directory = resolve("temp/artifacts/contributed-views-round3");
  mkdirSync(directory, { recursive: true });
  await page.screenshot({ path: `${directory}/tree-label-${process.env.UX_EVIDENCE_PHASE ?? "after"}.png` });
  const widths = await row.evaluate((element) => ({ width: element.clientWidth, scroll: element.scrollWidth }));
  expect(widths.scroll).toBeLessThanOrEqual(widths.width);
  expect(await page.locator(".vc-tree-description").evaluate((element) => element.getBoundingClientRect().width)).toBeGreaterThan(35);
});
