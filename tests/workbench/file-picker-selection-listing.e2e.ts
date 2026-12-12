import { mkdir, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "./fixtures.ts";

test("a file picker confirms only selected files still in the directory listing", async ({
  page,
}, testInfo) => {
  const root = testInfo.outputPath("a-directory-with-a-long-name-to-exercise-breadcrumbs", "selection");
  await mkdir(root, { recursive: true });
  await Promise.all(
    ["keep.txt", "removed.txt", ".hidden.txt", "swapped.txt"].map((name) =>
      writeFile(join(root, name), ""),
    ),
  );

  await page.goto("/tests/file-picker-selection-listing.fixture.html");
  await page.evaluate(async (directory) =>
    (await import("/tests/file-picker-selection-listing.fixture.ts")).openFiles(directory),
    root,
  );
  const dialog = page.getByRole("dialog", { name: "Open" });
  const keep = dialog.getByRole("option", { name: "keep.txt", exact: true });
  const removed = dialog.getByRole("option", { name: "removed.txt", exact: true });
  const hidden = dialog.getByRole("option", { name: ".hidden.txt", exact: true });
  const swapped = dialog.getByRole("option", { name: "swapped.txt", exact: true });
  await keep.click();
  await expect(keep).toHaveAttribute("aria-selected", "true");
  await removed.click();
  await swapped.click();
  await expect(keep).toHaveAttribute("aria-selected", "true");
  await expect(removed).toHaveAttribute("aria-selected", "true");
  await expect(swapped).toHaveAttribute("aria-selected", "true");

  await unlink(join(root, "removed.txt"));
  await unlink(join(root, "swapped.txt"));
  await mkdir(join(root, "swapped.txt"));
  await dialog.getByRole("button", { name: "Show hidden files" }).click();
  await expect(hidden).toBeVisible();
  await expect(removed).toHaveCount(0);
  await expect(swapped).toHaveAttribute("aria-selected", "false");
  await hidden.click();
  await expect(hidden).toHaveAttribute("aria-selected", "true");

  await dialog.getByRole("button", { name: "Hide hidden files" }).click();
  await expect(hidden).toHaveCount(0);
  await expect(keep).toHaveAttribute("aria-selected", "true");
  await dialog.getByRole("button", { name: "Open", exact: true }).click();

  const result = await page.evaluate(async () =>
    (await import("/tests/file-picker-selection-listing.fixture.ts")).selectedFiles(),
  );
  expect(result).toEqual([join(root, "keep.txt")]);
});
