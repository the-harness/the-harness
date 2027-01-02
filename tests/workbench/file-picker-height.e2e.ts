import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { expect, test, waitForWorkbench } from "./fixtures.ts";

for (const viewport of [{ width: 720, height: 260 }, { width: 480, height: 320 }]) {
  test.describe(`${viewport.width}×${viewport.height}`, () => {
    test.use({ viewport, hasTouch: viewport.width === 480, isMobile: viewport.width === 480 });
    test("directory picker keeps its actions usable", async ({ page }, testInfo) => {
      const directory = testInfo.outputPath("many-folders");
      const shortDirectory = testInfo.outputPath("short-folder");
      await Promise.all([
        mkdir(shortDirectory, { recursive: true }),
        ...Array.from({ length: 32 }, (_, index) =>
          mkdir(join(directory, `Folder ${String(index + 1).padStart(2, "0")}`), { recursive: true }),
        ),
      ]);
      await page.goto("/");
      await waitForWorkbench(page);
      await expect(page.getByRole("button", { name: "Harness connection", exact: true })).toHaveText("Local");
      const dialog = page.getByRole("dialog", { name: "Select folder", exact: true });
      const openPicker = async (path: string) => {
        await page.evaluate(async (path) =>
          (await import("/tests/file-picker-parent.fixture.ts")).openDirectory(path), path);
        await expect(dialog.getByRole("listbox")).toHaveAttribute("aria-busy", "false");
      };
      await openPicker(directory);
      const cancel = dialog.getByRole("button", { name: "Cancel", exact: true });
      const confirm = dialog.getByRole("button", { name: "Open", exact: true });
      await expect(cancel).toBeInViewport({ ratio: 1 });
      await expect(confirm).toBeInViewport({ ratio: 1 });
      const last = dialog.getByRole("option", { name: "Folder 32", exact: true });
      await last.scrollIntoViewIfNeeded();
      await expect(last).toBeInViewport({ ratio: 1 });
      await expect.poll(() => dialog.getByRole("listbox").evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
      if (viewport.width === 480) await cancel.tap();
      else await cancel.click();
      await expect(dialog).toHaveCount(0);

      await openPicker(shortDirectory);
      await expect(dialog.getByRole("option", { name: "..", exact: true })).toBeInViewport({ ratio: 1 });
      await expect(confirm).toBeInViewport({ ratio: 1 });
      if (viewport.width === 480) await confirm.tap();
      else await confirm.click();
      await expect(dialog).toHaveCount(0);
    });
  });
}
