import { expect, test } from "./component-fixtures.ts";

test("IME Escape keeps a notification confirmation open", async ({ page }) => {
  await page.goto("/tests/empty.html");
  await page.evaluate(async () => (await import("/tests/ui-notification-polish.fixture.ts")).show(["Save", "Cancel"], 1));
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toBeVisible();
  for (const composition of [{ isComposing: true }, { keyCode: 229 }]) {
    await dialog.getByRole("button", { name: "Cancel", exact: true }).dispatchEvent("keydown", { key: "Escape", bubbles: true, cancelable: true, ...composition });
    await expect(dialog).toBeVisible();
  }
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
});
