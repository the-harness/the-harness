import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, waitForWorkbench, type Page, type Dialog } from "./fixtures.ts";

test.setTimeout(60_000);

async function mount(page: Page, name: string) {
  const root = join(import.meta.dirname, "../../temp/artifacts/menu-target-root", name);
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, "target.txt"), "Original");
  await page.goto("/");
  await waitForWorkbench(page);
  const workspace = await page.evaluate(async (root) =>
    (await import("/tests/explorer-menu-target.fixture.ts")).create(root), root);
  const tree = page.getByRole("tree", { name: "Explorer", exact: true });
  await expect(tree.getByRole("treeitem", { name: "target.txt", exact: true })).toBeVisible();
  return { root, workspace, tree };
}

async function shot(page: Page, name: string) {
  if (process.env.HARNESS_UX_EVIDENCE) {
    await page.locator(".files-panel").screenshot({ path: `${process.env.HARNESS_UX_EVIDENCE}/${name}.png` });
  }
}

test("Explorer respects customized and disabled shortcuts only on the focused tree", async ({ page }) => {
  const { workspace, tree } = await mount(page, `shortcuts-${Date.now()}`);
  try {
    await page.evaluate(async () =>
      (await import("/tests/explorer-menu-target.fixture.ts")).customizeShortcuts());
    const row = tree.getByRole("treeitem", { name: "target.txt", exact: true });
    const input = tree.getByRole("textbox", { name: "Rename to", exact: true });
    await row.click();
    await tree.press("F2");
    await expect(input).toHaveCount(0);
    await tree.press("Delete");
    await expect(page.getByRole("alertdialog")).toHaveCount(0);
    await tree.press("F3");
    const find = page.getByRole("textbox", { name: "Find in tree", exact: true });
    await find.press("Control+F2");
    await expect(find).toBeFocused();
    await expect(input).toHaveCount(0);
    await find.press("Escape");
    await tree.press("Control+F2");
    await expect(input).toBeFocused();
    await expect(input).toHaveValue("target.txt");
    await input.press("Escape");
    await expect(row).toBeVisible();
  } finally {
    await page.evaluate(async (created) =>
      (await import("/tests/explorer-menu-target.fixture.ts")).remove(created), workspace);
  }
});

test("Explorer closes the context menu when its file row disappears", async ({ page }) => {
  const { root, workspace, tree } = await mount(page, `menu-${Date.now()}`);
  try {
    const row = tree.getByRole("treeitem", { name: "target.txt", exact: true });
    const menu = page.getByRole("menu", { name: "Actions for target.txt", exact: true });
    await row.click({ button: "right" });
    await expect(menu).toBeVisible();
    writeFileSync(join(root, "neighbor.txt"), "Neighbor");
    await page.evaluate(async (root) => (await import("/tests/explorer-menu-target.fixture.ts")).refresh(root), root);
    await expect(tree.getByRole("treeitem", { name: "neighbor.txt", exact: true })).toBeVisible();
    await expect(menu).toBeVisible();
    renameSync(join(root, "target.txt"), join(root, "moved.txt"));
    await page.evaluate(async (root) => (await import("/tests/explorer-menu-target.fixture.ts")).refresh(root), root);
    await expect(row).toHaveCount(0);
    await expect(menu).toHaveCount(0);
    writeFileSync(join(root, "target.txt"), "Replacement");
    await page.evaluate(async (root) => (await import("/tests/explorer-menu-target.fixture.ts")).refresh(root), root);
    await expect(row).toBeVisible();
    await shot(page, "menu-retired");
    await expect(menu).toHaveCount(0);
  } finally {
    await page.evaluate(async (created) =>
      (await import("/tests/explorer-menu-target.fixture.ts")).remove(created), workspace);
  }
});

test("Explorer dismisses Delete confirmation when its target leaves the tree", async ({ page }) => {
  const { root, workspace, tree } = await mount(page, `confirmation-${Date.now()}`);
  const original = join(root, "target.txt");
  try {
    const row = tree.getByRole("treeitem", { name: "target.txt", exact: true });
    await row.click({ button: "right" });
    const native = Promise.withResolvers<Dialog>();
    page.once("dialog", native.resolve);
    const dialog = page.getByRole("alertdialog", { name: "Permanently delete “target.txt”?", exact: true });
    const click = page.getByRole("menuitem", { name: "Delete…", exact: true }).click();
    const kind = await Promise.race([
      native.promise.then((dialog) => ({ native: dialog })),
      dialog.waitFor().then(() => ({ native: undefined })),
    ]);
    renameSync(original, join(root, "moved.txt"));
    if (kind.native) {
      writeFileSync(original, "Replacement");
      await kind.native.accept();
      await click;
      await expect.poll(() => existsSync(original)).toBe(false);
      await expect(row).toHaveCount(0);
    } else {
      await click;
      await page.evaluate(async (root) => (await import("/tests/explorer-menu-target.fixture.ts")).refresh(root), root);
      await expect(dialog).toHaveCount(0);
      await expect(row).toHaveCount(0);
      writeFileSync(original, "Replacement");
      await page.evaluate(async (root) => (await import("/tests/explorer-menu-target.fixture.ts")).refresh(root), root);
      await expect(row).toBeVisible();
    }
    await shot(page, "confirmation-retired");
    expect(existsSync(original)).toBe(true);
    expect(readFileSync(original, "utf8")).toBe("Replacement");
    await row.click({ button: "right" });
    await page.getByRole("menuitem", { name: "Delete…", exact: true }).click();
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(tree).toBeFocused();
    expect(readFileSync(original, "utf8")).toBe("Replacement");
    await row.click({ button: "right" });
    await page.getByRole("menuitem", { name: "Delete…", exact: true }).click();
    await dialog.getByRole("button", { name: "Delete", exact: true }).click();
    await expect.poll(() => existsSync(original)).toBe(false);
  } finally {
    await page.evaluate(async (created) =>
      (await import("/tests/explorer-menu-target.fixture.ts")).remove(created), workspace);
  }
});
