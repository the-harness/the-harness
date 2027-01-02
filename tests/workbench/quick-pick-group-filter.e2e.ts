import { expect, test } from "./component-fixtures.ts";

test("grouped quick pick hides empty groups and displays an honest empty state", async ({ page }) => {
  await page.goto("/tests/empty.html");
  await page.evaluate(() => import("/tests/quick-pick-group-filter.fixture.ts"));
  await page.getByRole("button", { name: "Open grouped picker" }).click();
  const input = page.getByRole("combobox");
  await input.fill("Vite");
  await expect(page.getByRole("separator")).toHaveText(["Tools"]);
  await input.fill("unknown candidate");
  await expect(page.getByRole("status")).toHaveText("No matching items");
  await expect(page.getByRole("checkbox", { name: "Toggle all checkboxes" })).not.toBeChecked();
  await expect(input).not.toHaveAttribute("aria-activedescendant");
  await input.fill("Vite");
});
