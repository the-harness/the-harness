import { expect, test } from "./fixtures.ts";

test("pointer-opened command palette restores its button even when clicking does not focus it", async ({ page }, testInfo) => {
  await page.goto("/");
  const opener = page.getByRole("button", { name: "Open command palette", exact: true });
  const previous = page.getByRole("button", { name: "Manage", exact: true });
  await previous.focus();
  await opener.evaluate((button) => button.click());
  const input = page.getByRole("combobox", { name: "Search commands", exact: true });
  await expect(input).toBeFocused();
  await input.press("Escape");
  await expect(input).toBeHidden();
  await page.screenshot({ path: testInfo.outputPath("palette-return-focus.png") });
  await expect(opener).toBeFocused();
  await previous.focus();
  await page.keyboard.press("ControlOrMeta+Shift+p");
  await expect(input).toBeFocused();
  await input.press("Escape");
  await expect(previous).toBeFocused();
});
