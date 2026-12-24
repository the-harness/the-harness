import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "./fixtures.ts";

const evidence = process.env.HARNESS_UX_EVIDENCE;
test.setTimeout(60_000);

test("file picker cancels pending path drafts after explicit directory navigation", async ({ page }, testInfo) => {
  const root = testInfo.outputPath("draft-project");
  await mkdir(join(root, "child"), { recursive: true });
  await writeFile(join(root, "child", "result.txt"), "");
  await page.goto("/tests/file-picker-selection-listing.fixture.html");
  await page.evaluate(async (root) => (await import("/tests/file-picker-selection-listing.fixture.ts")).openFiles(root), root);
  const dialog = page.getByRole("dialog", { name: "Open", exact: true });
  const path = dialog.getByRole("combobox", { name: "Path", exact: true });
  await expect(dialog.getByRole("option", { name: "child", exact: true })).toBeVisible({ timeout: 30_000 });
  await page.clock.install();
  await path.fill(`${root}/`);
  await dialog.getByRole("option", { name: "child", exact: true }).press("Enter");
  await expect(dialog.getByRole("option", { name: "result.txt", exact: true })).toBeVisible();
  await page.clock.runFor(250);
  await expect(dialog.getByRole("listbox")).toHaveAttribute("aria-busy", "false");
  if (evidence) await page.screenshot({ path: `${evidence}/picker-draft-navigation.png` });
  await expect(dialog.getByRole("option", { name: "result.txt", exact: true })).toBeVisible();
});
