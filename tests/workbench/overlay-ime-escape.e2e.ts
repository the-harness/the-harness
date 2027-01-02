import { expect, test } from "./component-fixtures.ts";

test("IME Escape preserves notifications until a normal Escape dismisses them", async ({ page }) => {
  await page.route("**/notification-ime-fixture", route =>
    route.fulfill({ contentType: "text/html", body: '<!doctype html><div id="app"></div><input aria-label="Message" placeholder="Type a message" style="position:fixed;top:24px;left:24px;width:320px">' }),
  );
  await page.goto("/notification-ime-fixture");
  await page.evaluate(async () => {
    (await import("/tests/ui-notification-polish.fixture.ts")).showNotifications();
  });
  const input = page.getByRole("textbox", { name: "Message", exact: true });
  const toasts = page.locator(".ui-notification-toast");
  await input.fill("composing");
  await expect(toasts).toHaveCount(2);
  for (const composition of [{ isComposing: true }, { keyCode: 229 }]) {
    await input.dispatchEvent("keydown", { key: "Escape", bubbles: true, cancelable: true, ...composition });
    await expect(toasts).toHaveCount(2);
  }
  await input.press("Escape");
  await expect(toasts).toHaveCount(0);
});

test("legacy IME Escape keeps command palette and quick input open", async ({ page }) => {
  await page.goto("/tests/empty.html");
  await page.evaluate(() => import("/tests/overlay-focus.fixture.ts"));
  const opener = page.getByRole("button", { name: "Open palette", exact: true });
  await opener.click();
  const palette = page.getByRole("combobox", { name: "Search commands" });
  await palette.dispatchEvent("keydown", { key: "Escape", keyCode: 229, bubbles: true, cancelable: true });
  await expect(palette).toBeFocused();
  await palette.press("Escape");
  await expect(opener).toBeFocused();

  await opener.click();
  await palette.fill("Open quick input");
  await palette.press("Enter");
  const input = page.getByRole("textbox", { name: "Enter value", exact: true });
  await expect(input).toBeFocused();
  await input.dispatchEvent("keydown", { key: "Escape", keyCode: 229, bubbles: true, cancelable: true });
  await expect(input).toBeFocused();
  await input.press("Escape");
  await expect(opener).toBeFocused();
});
