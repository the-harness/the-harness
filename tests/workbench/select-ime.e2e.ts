import { expect, test, waitForWorkbench, type Page } from "./fixtures.ts";

async function openSettings(page: Page) {
  await page.goto("/");
  await waitForWorkbench(page);
  await page.getByRole("button", { name: "Manage", exact: true }).click();
  await page.getByRole("menuitem", { name: "Settings", exact: true }).click();
  return page.getByRole("combobox", { name: "Color theme", exact: true, includeHidden: true });
}

async function capture(page: Page, name: string) {
  if (process.env.SELECT_IME_SCREENSHOT_DIR) {
    await page.screenshot({
      path: `${process.env.SELECT_IME_SCREENSHOT_DIR}/${name}.png`,
      animations: "disabled",
    });
  }
}

for (const legacy of [false, true]) {
  test(`a selector keeps its pending choice during ${legacy ? "legacy 229" : "composing"} keys`, async ({ page }) => {
    const trigger = await openSettings(page);
    await trigger.focus();
    await trigger.press("ArrowDown");
    const list = page.getByRole("listbox", { name: "Color theme", exact: true });
    const dark = list.getByRole("option", { name: "Dark 2026", exact: true });
    await page.keyboard.press("ArrowDown");
    await expect(dark).toBeFocused();

    for (const key of ["Enter", "Escape", "ArrowDown"]) {
      await dark.dispatchEvent("keydown", {
        key,
        code: key,
        isComposing: !legacy,
        keyCode: legacy ? 229 : 0,
        bubbles: true,
        cancelable: true,
      });
      await capture(page, `${legacy ? "legacy" : "composing"}-${key.toLowerCase()}`);
      await expect(list).toBeVisible();
      await expect(dark).toBeFocused();
      await expect(trigger).toHaveText("System");
    }

    await dark.press("Enter");
    await expect(list).toHaveCount(0);
    await expect(trigger).toHaveText("Dark 2026");
    await expect(trigger).toBeFocused();
    await trigger.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Escape");
    await expect(trigger).toHaveText("Dark 2026");
    await expect(trigger).toBeFocused();
  });
}

test("a selector trigger ignores a legacy composition confirmation", async ({ page }) => {
  const trigger = await openSettings(page);
  await trigger.focus();
  await trigger.dispatchEvent("keydown", {
    key: "Enter",
    code: "Enter",
    keyCode: 229,
    bubbles: true,
    cancelable: true,
  });
  await capture(page, "trigger-confirmation");
  await expect(page.getByRole("listbox", { name: "Color theme", exact: true })).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await trigger.press("ArrowDown");
  await expect(page.getByRole("listbox", { name: "Color theme", exact: true })).toBeVisible();
});
