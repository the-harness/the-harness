import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { homedir } from "node:os";
import { expect, test, waitForWorkbench } from "./fixtures.ts";

for (const width of [390, 1440]) {
  test(`Enter opens the highlighted parent folder at ${width}px`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 760 });
    const directory = testInfo.outputPath("parent-folder", "child-folder");
    await mkdir(directory, { recursive: true });
    await page.goto("/");
    await waitForWorkbench(page);
    await expect(page.getByRole("region", { name: "Conversations", exact: true })).toBeVisible();
    await page.evaluate(async (directory) =>
      (await import("/tests/file-picker-parent.fixture.ts")).openDirectory(directory), directory);
    const dialog = page.getByRole("dialog", { name: "Select folder", exact: true });
    const path = dialog.getByRole("combobox", { name: "Path", exact: true });
    await expect(dialog.getByRole("listbox")).toHaveAttribute("aria-busy", "false");
    const readDirectory = async () => {
      const value = await path.inputValue();
      return value.startsWith("~") ? `${homedir()}${value.slice(1)}` : value;
    };
    await expect.poll(readDirectory).toBe(directory);
    await expect(dialog.getByRole("option", { name: "..", exact: true })).toBeVisible();
    await path.press("ArrowDown");
    await expect(dialog.getByRole("option", { name: "..", exact: true })).toHaveClass(/active/);
    await path.press("Enter");
    try {
      await expect(dialog).toBeVisible();
      await expect.poll(readDirectory).toBe(dirname(directory));
    } finally {
      await page.screenshot({ path: testInfo.outputPath("parent-navigation.png") });
    }
  });
}
