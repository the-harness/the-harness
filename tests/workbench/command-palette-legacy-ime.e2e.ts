import { expect, test } from "./fixtures.ts";

test("legacy IME Enter does not execute a command or change the palette selection", async ({ page }) => {
  await page.route("**/palette-legacy-ime", route => route.fulfill({ contentType: "text/html", body: '<!doctype html><div id="app"></div>' }));
  await page.goto("/palette-legacy-ime");
  await page.evaluate(() => import("/tests/overlay-focus.fixture.ts"));
  await page.getByRole("button", { name: "Open palette", exact: true }).click();
  const input = page.getByRole("combobox", { name: "Search commands", exact: true });
  const active = await input.getAttribute("aria-activedescendant");
  await input.dispatchEvent("keydown", { key: "ArrowDown", keyCode: 229, bubbles: true, cancelable: true });
  if (process.env.CAPTURE_BEFORE) await page.screenshot({ path: `${process.env.CAPTURE_BEFORE}/palette-ime-before.png` });
  await expect(input).toHaveAttribute("aria-activedescendant", active!);
  await input.dispatchEvent("keydown", { key: "Enter", keyCode: 229, bubbles: true, cancelable: true });
  await expect(input).toBeVisible();
  if (process.env.CAPTURE_AFTER) await page.screenshot({ path: `${process.env.CAPTURE_AFTER}/palette-ime-after.png` });
  await input.press("Enter");
  await expect(input).toBeHidden();
});
