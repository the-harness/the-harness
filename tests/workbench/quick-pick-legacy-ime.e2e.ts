import { expect, test } from "./component-fixtures.ts";

test("legacy IME Enter and arrows do not accept or move quick pick", async ({ page }) => {
  await page.goto("/tests/empty.html");
  await page.evaluate(() => import("/tests/quick-pick-group-filter.fixture.ts"));
  await page.getByRole("button", { name: "Open grouped picker" }).click();
  const input = page.getByRole("combobox");
  const active = await input.getAttribute("aria-activedescendant");
  await input.dispatchEvent("keydown", { key: "ArrowDown", keyCode: 229, bubbles: true, cancelable: true });
  await expect(input).toHaveAttribute("aria-activedescendant", active!);
  await input.dispatchEvent("keydown", { key: "Enter", keyCode: 229, bubbles: true, cancelable: true });
  await expect(input).toBeVisible();
});

test("legacy IME Enter does not submit a text input", async ({ page }) => {
  await page.goto("/tests/empty.html");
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
