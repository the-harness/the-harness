import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, waitForWorkbench } from "./fixtures.ts";

test("Explorer discards a rename draft when its original row disappears", async ({ page }) => {
  test.setTimeout(60_000);
  const root = join(import.meta.dirname, "../../temp/artifacts/menu-target-root", `rename-${Date.now()}`);
  mkdirSync(root, { recursive: true });
  const original = join(root, "target.txt");
  writeFileSync(original, "Original");
  await page.goto("/");
  await waitForWorkbench(page);
  const workspace = await page.evaluate(async (root) =>
    (await import("/tests/explorer-menu-target.fixture.ts")).create(root), root);
  try {
    const tree = page.getByRole("tree", { name: "Explorer", exact: true });
    const row = tree.getByRole("treeitem", { name: "target.txt", exact: true });
    await row.click({ button: "right" });
    await page.getByRole("menuitem", { name: "Rename", exact: true }).click();
    const input = tree.getByRole("textbox", { name: "Rename to", exact: true });
    await input.fill("discarded-draft.txt");
    renameSync(original, join(root, "moved.txt"));
    await page.evaluate(async (root) => (await import("/tests/explorer-menu-target.fixture.ts")).refresh(root), root);
    await expect(tree.getByRole("treeitem", { name: "moved.txt", exact: true })).toBeVisible();
    await expect(row).toHaveCount(0);
    await expect(input).toHaveCount(0);
    writeFileSync(original, "Replacement");
    await page.evaluate(async (root) => (await import("/tests/explorer-menu-target.fixture.ts")).refresh(root), root);
    await expect(row).toBeVisible();
    if (process.env.HARNESS_UX_EVIDENCE) {
      await page.locator(".files-panel").screenshot({ path: `${process.env.HARNESS_UX_EVIDENCE}/rename-retired.png` });
    }
    await expect(input).toHaveCount(0);
    expect(existsSync(join(root, "discarded-draft.txt"))).toBe(false);
    expect(readFileSync(original, "utf8")).toBe("Replacement");
    await row.click({ button: "right" });
    await page.getByRole("menuitem", { name: "Rename", exact: true }).click();
    await input.fill("enter-renamed.txt");
    await input.press("Enter");
    const renamed = tree.getByRole("treeitem", { name: "enter-renamed.txt", exact: true });
    await expect(renamed).toBeVisible();
    await renamed.click({ button: "right" });
    await page.getByRole("menuitem", { name: "Rename", exact: true }).click();
    await input.fill("blur-renamed.txt");
    await input.press("Tab");
    await expect(tree.getByRole("treeitem", { name: "blur-renamed.txt", exact: true })).toBeVisible();
    expect(readFileSync(join(root, "blur-renamed.txt"), "utf8")).toBe("Replacement");
  } finally {
    await page.evaluate(async (created) =>
      (await import("/tests/explorer-menu-target.fixture.ts")).remove(created), workspace);
  }
});
