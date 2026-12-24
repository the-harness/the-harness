import { expect, test } from "./fixtures.ts";

test("legacy IME Enter and arrows do not accept or move quick pick", async ({ page }) => {
  await page.route("**/quick-pick-groups", route => route.fulfill({ contentType: "text/html", body: '<!doctype html><div id="app"></div>' }));
  await page.goto("/quick-pick-groups");
  await page.evaluate(() => import("/tests/quick-pick-group-filter.fixture.ts"));
  await page.getByRole("button", { name: "Open grouped picker" }).click();
  const input = page.getByRole("combobox");
  const active = await input.getAttribute("aria-activedescendant");
  await input.dispatchEvent("keydown", { key: "ArrowDown", keyCode: 229, bubbles: true, cancelable: true });
  if (process.env.CAPTURE_BEFORE) await page.screenshot({ path: `${process.env.CAPTURE_BEFORE}/ime-before.png` });
  await expect(input).toHaveAttribute("aria-activedescendant", active!);
  await input.dispatchEvent("keydown", { key: "Enter", keyCode: 229, bubbles: true, cancelable: true });
  await expect(input).toBeVisible();
  if (process.env.CAPTURE_AFTER) await page.screenshot({ path: `${process.env.CAPTURE_AFTER}/ime-after.png` });
});

test("legacy IME Enter does not submit a text input", async ({ page }) => {
  await page.route("**/text-input-legacy-ime", route => route.fulfill({ contentType: "text/html", body: '<!doctype html><div id="app"></div>' }));
  await page.goto("/text-input-legacy-ime");
  await page.evaluate(() => import("/tests/overlay-focus.fixture.ts"));
  await page.getByRole("button", { name: "Open palette", exact: true }).click();
  await page.getByRole("combobox").fill("Open quick input");
  await page.keyboard.press("Enter");
  const input = page.getByRole("textbox", { name: "Enter value", exact: true });
  await input.fill("composing");
  await input.dispatchEvent("keydown", { key: "Enter", keyCode: 229, bubbles: true, cancelable: true });
  await expect(input).toBeVisible();
  await input.press("Enter");
  await expect(input).toBeHidden();
});
