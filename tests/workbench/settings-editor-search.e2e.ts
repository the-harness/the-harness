import { expect, test, waitForWorkbench, type Page } from "./fixtures.ts";

test.setTimeout(120_000);

async function capture(page: Page, name: string) {
  if (process.env.UX_SCREENSHOT_DIR) await page.screenshot({ path: `${process.env.UX_SCREENSHOT_DIR}/${name}.png` });
}

test("Settings filters search results in the dialog and resets when reopened", async ({ page }) => {
  await page.goto("/");
  await waitForWorkbench(page);
  await page.keyboard.press("ControlOrMeta+,");
  const dialog = page.getByRole("dialog", { name: "Settings", exact: true });
  await expect(dialog.getByRole("button", { name: "Open Settings in Editor", exact: true })).toHaveCount(0);
  await dialog.getByRole("searchbox", { name: "Search settings", exact: true }).fill("word wrap");
  await capture(page, "settings-search-transfer");
  await expect(dialog.getByRole("searchbox", { name: "Search settings", exact: true })).toHaveValue("word wrap");
  await expect(dialog.getByRole("region", { name: "Settings results" }).getByRole("combobox", { name: "Color theme" })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await page.keyboard.press("ControlOrMeta+,");
  const reopened = page.getByRole("dialog", { name: "Settings", exact: true });
  await expect(reopened.getByRole("searchbox", { name: "Search settings", exact: true })).toHaveValue("");
  await expect(reopened.getByRole("button", { name: "Layout", exact: true })).toBeVisible();
});

