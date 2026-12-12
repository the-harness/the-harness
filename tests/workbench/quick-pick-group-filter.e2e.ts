import { expect, test } from "./fixtures.ts";

test("grouped quick pick hides empty groups and displays an honest empty state", async ({ page }) => {
  await page.route("**/quick-pick-groups", route => route.fulfill({ contentType: "text/html", body: '<!doctype html><div id="app"></div>' }));
  await page.goto("/quick-pick-groups");
  await page.evaluate(() => import("/tests/quick-pick-group-filter.fixture.ts"));
  await page.getByRole("button", { name: "Open grouped picker" }).click();
  const input = page.getByRole("combobox");
  await input.fill("Vite");
  if (process.env.CAPTURE_BEFORE) {
    await page.screenshot({ path: `${process.env.CAPTURE_BEFORE}/groups-before.png` });
    return;
  }
  await expect(page.getByRole("separator")).toHaveText(["Tools"]);
  await input.fill("unknown candidate");
  await expect(page.getByRole("status")).toHaveText("No matching items");
  await expect(page.getByRole("checkbox", { name: "Toggle all checkboxes" })).not.toBeChecked();
  await expect(input).not.toHaveAttribute("aria-activedescendant");
  await input.fill("Vite");
  if (process.env.CAPTURE_AFTER) await page.screenshot({ path: `${process.env.CAPTURE_AFTER}/groups-after.png` });
});
