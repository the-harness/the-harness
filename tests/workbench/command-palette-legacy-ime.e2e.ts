import { expect, test } from "./component-fixtures.ts";

test("legacy IME Enter does not execute a command or change the palette selection", async ({ page }) => {
  await page.goto("/tests/empty.html");
  await page.evaluate(() => import("/tests/overlay-focus.fixture.ts"));
  await page.getByRole("button", { name: "Open palette", exact: true }).click();
  const input = page.getByRole("combobox", { name: "Search commands", exact: true });
  const active = await input.getAttribute("aria-activedescendant");
  await input.dispatchEvent("keydown", { key: "ArrowDown", keyCode: 229, bubbles: true, cancelable: true });
  await expect(input).toHaveAttribute("aria-activedescendant", active!);
  await input.dispatchEvent("keydown", { key: "Enter", keyCode: 229, bubbles: true, cancelable: true });
  await expect(input).toBeVisible();
  await input.press("Enter");
  await expect(input).toBeHidden();
});
