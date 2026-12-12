import { mkdirSync } from "node:fs";
import { expect, test, waitForWorkbench } from "./fixtures.ts";

const evidence = process.env.COMPOSER_EVIDENCE;

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Open command palette", exact: true }).click();
  await page.getByRole("combobox", { name: "Search commands", exact: true }).fill(">New conversation");
  await page.keyboard.press("Enter");
  await waitForWorkbench(page);
});

for (const scenario of ["backtab", "selection", "blur"] as const) {
  test(`slash suggestions preserve ${scenario} input behavior`, async ({ page }) => {
    const composer = page.getByRole("textbox", { name: "Message Harness", exact: true });
    await composer.fill("/ti");
    const menu = page.getByRole("listbox", { name: "Slash commands", exact: true });
    await expect(menu).toBeVisible();
    if (scenario === "backtab") await composer.press("Shift+Tab");
    if (scenario === "selection") await composer.press("Shift+ArrowUp");
    if (scenario === "blur") await page.getByRole("button", { name: "Attach images", exact: true }).focus();
    if (evidence) {
      mkdirSync(evidence, { recursive: true });
      await page.screenshot({ path: `${evidence}/${scenario}.png` });
    }
    await expect(composer).toHaveValue("/ti");
    if (scenario === "backtab") await expect(composer).not.toBeFocused();
    if (scenario === "selection") {
      expect(await composer.evaluate((element: HTMLTextAreaElement) => element.selectionStart < element.selectionEnd)).toBe(true);
    }
    if (scenario === "blur") await expect(menu).toHaveCount(0);
  });
}

test("slash suggestions can be dismissed from a keyboard focused option", async ({ page }) => {
  const composer = page.getByRole("textbox", { name: "Message Harness", exact: true });
  await composer.fill("/ti");
  const option = page.getByRole("option", { name: /^\/title\b/ });
  await option.focus();
  await option.press("Escape");
  if (evidence) await page.screenshot({ path: `${evidence}/option-escape.png` });
  await expect(page.getByRole("listbox", { name: "Slash commands", exact: true })).toHaveCount(0);
  await expect(composer).toBeFocused();
  await expect(composer).toHaveValue("/ti");
});
