import { expect, test } from "./fixtures.ts";
import { mkdirSync } from "node:fs";
const capture = process.env.OVERLAY_CAPTURE;
test.setTimeout(120_000);
test.beforeEach(async ({ page }) => {
  await page.route("**/overlay-audit", route => route.fulfill({ contentType: "text/html", body: '<!doctype html><div id="app"></div>' }));
  await page.goto("/overlay-audit");
  await page.evaluate(async () => (await import("/tests/overlay-audit.fixture.ts")).mount());
});
test("disabled action menu triggers cannot open and close when disabled while open", async ({ page }) => {
  const trigger = page.getByRole("button", { name: "Disabled actions", exact: true });
  if (capture) { mkdirSync(capture, { recursive: true }); await page.screenshot({ path: `${capture}/disabled-action.png` }); }
  await expect(trigger).toBeDisabled();
  await page.evaluate(async () => (await import("/tests/overlay-audit.fixture.ts")).setActionDisabled(false));
  await trigger.click();
  await expect(page.getByRole("menu", { name: "Disabled actions" })).toBeVisible();
  await page.evaluate(async () => (await import("/tests/overlay-audit.fixture.ts")).setActionDisabled(true));
  await expect(page.getByRole("menu", { name: "Disabled actions" })).toBeHidden();
  await expect(trigger).toBeDisabled();
});
