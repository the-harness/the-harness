import { expect, test, waitForWorkbench, type Page } from "./fixtures.ts";

test.setTimeout(120_000);

async function capture(page: Page, name: string) {
  if (process.env.UX_SCREENSHOT_DIR) await page.screenshot({ path: `${process.env.UX_SCREENSHOT_DIR}/${name}.png` });
}

test("Settings keeps its search when moved into an editor", async ({ page }) => {
  await page.goto("/");
  await waitForWorkbench(page);
  await page.keyboard.press("ControlOrMeta+,");
  const dialog = page.getByRole("dialog", { name: "Settings", exact: true });
  await dialog.getByRole("searchbox", { name: "Search settings", exact: true }).fill("word wrap");
  await dialog.getByRole("button", { name: "Open Settings in Editor", exact: true }).click();
  await capture(page, "settings-search-transfer");
  await expect(page.getByRole("searchbox", { name: "Search settings", exact: true })).toHaveValue("word wrap");
  await expect(page.getByRole("region", { name: "Settings results" }).getByRole("combobox", { name: "Color theme" })).toHaveCount(0);
  await page.keyboard.press("ControlOrMeta+,");
  const reopened = page.getByRole("dialog", { name: "Settings", exact: true });
  await expect(reopened.getByRole("searchbox", { name: "Search settings", exact: true })).toHaveValue("");
  await expect(reopened.getByRole("button", { name: "Layout", exact: true })).toBeVisible();
});

