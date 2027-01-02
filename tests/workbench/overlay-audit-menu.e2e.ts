import { expect, test } from "./component-fixtures.ts";
test.setTimeout(120_000);
test.beforeEach(async ({ page }) => {
  await page.goto("/tests/empty.html");
  await page.evaluate(async () => (await import("/tests/overlay-audit.fixture.ts")).mount());
});
test("disabled action menu triggers cannot open and close when disabled while open", async ({ page }) => {
  const trigger = page.getByRole("button", { name: "Disabled actions", exact: true });
  await expect(trigger).toBeDisabled();
  await page.evaluate(async () => (await import("/tests/overlay-audit.fixture.ts")).setActionDisabled(false));
  await trigger.click();
  await expect(page.getByRole("menu", { name: "Disabled actions" })).toBeVisible();
  await page.evaluate(async () => (await import("/tests/overlay-audit.fixture.ts")).setActionDisabled(true));
  await expect(page.getByRole("menu", { name: "Disabled actions" })).toBeHidden();
  await expect(trigger).toBeDisabled();
});
