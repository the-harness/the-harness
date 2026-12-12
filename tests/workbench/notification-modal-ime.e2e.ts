import { expect, test } from "./fixtures.ts";

test("IME Escape keeps a notification confirmation open", async ({ page }) => {
  await page.route("**/notification-modal-ime", route => route.fulfill({ contentType: "text/html", body: '<!doctype html><div id="app"></div>' }));
  await page.goto("/notification-modal-ime");
  await page.evaluate(async () => (await import("/tests/ui-notification-polish.fixture.ts")).show(["Save", "Cancel"], 1));
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toBeVisible();
  for (const composition of [{ isComposing: true }, { keyCode: 229 }]) {
    await dialog.getByRole("button", { name: "Cancel", exact: true }).dispatchEvent("keydown", { key: "Escape", bubbles: true, cancelable: true, ...composition });
    if (process.env.CAPTURE_BEFORE) await page.screenshot({ path: `${process.env.CAPTURE_BEFORE}/modal-ime-before.png` });
    await expect(dialog).toBeVisible();
  }
  if (process.env.CAPTURE_AFTER) await page.screenshot({ path: `${process.env.CAPTURE_AFTER}/modal-ime-after.png` });
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
});
