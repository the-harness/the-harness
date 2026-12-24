import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "./fixtures.ts";

const evidence = process.env.HARNESS_UX_EVIDENCE;
test.setTimeout(60_000);

test("empty expanded Explorer roots can be collapsed from the toolbar", async ({ page }, testInfo) => {
  const root = testInfo.outputPath("empty-project");
  await mkdir(root, { recursive: true });
  await page.goto("/tests/explorer-expanded-refresh.fixture.html");
  await page.evaluate(async (root) => (await import("/tests/explorer-expanded-refresh.fixture.ts")).mountExplorer(root), root);
  const row = page.getByRole("treeitem", { name: /^empty-project,/ });
  await expect(row).toHaveAttribute("aria-expanded", "true");
  const collapse = page.getByRole("button", { name: "Collapse Folders", exact: true });
  if (evidence) await page.screenshot({ path: `${evidence}/empty-collapse.png` });
  await expect(collapse).toBeEnabled();
  await collapse.click();
  await expect(row).toHaveAttribute("aria-expanded", "false");
});

test("modified Delete shortcuts do not trigger permanent file deletion", async ({ page }, testInfo) => {
  const root = testInfo.outputPath("shortcut-project");
  await mkdir(root, { recursive: true });
  await writeFile(join(root, "keep.txt"), "keep");
  await page.goto("/tests/explorer-expanded-refresh.fixture.html");
  await page.evaluate(async (root) => (await import("/tests/explorer-expanded-refresh.fixture.ts")).mountExplorer(root), root);
  const tree = page.getByRole("tree", { name: "Explorer", exact: true });
  await tree.getByRole("treeitem", { name: "keep.txt", exact: true }).click();
  const dialog = page.getByRole("alertdialog", { name: "Permanently delete “keep.txt”?", exact: true });
  for (const shortcut of ["Control+Delete", "Alt+Delete"]) {
    await tree.press(shortcut);
    await expect(dialog).toHaveCount(0);
  }
  if (evidence) await page.screenshot({ path: `${evidence}/modified-delete.png` });
  await tree.press("Delete");
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(tree).toBeFocused();
  await expect(tree.getByRole("treeitem", { name: "keep.txt", exact: true })).toBeVisible();
});

