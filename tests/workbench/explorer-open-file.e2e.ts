import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { captureBrowserErrors } from "../helpers/browser-errors.ts";
import { expect, test, waitForWorkbench } from "./fixtures.ts";

test("Files and Changes register together in the workspace sidebar", async ({ page }) => {
  await page.goto("/");
  await waitForWorkbench(page);
  const files = page.getByRole("button", { name: "Files", exact: true });
  const changes = page.getByRole("button", { name: "Changes", exact: true });
  await expect(files).toBeVisible();
  await expect(changes).toBeVisible();
  await changes.click();
  await expect(changes).toHaveAttribute("aria-expanded", "true");
  await files.click();
  await expect(page.getByRole("tree", { name: "Explorer", exact: true })).toBeVisible();
});

for (const destination of ["active", "side"]) {
  test(`opening an Explorer selection in the ${destination} group pins every selected file`, async ({ page }, testInfo) => {
    const root = testInfo.outputPath("explorer-selection");
    await mkdir(root, { recursive: true });
    await writeFile(join(root, "a.txt"), "First file");
    await writeFile(join(root, "b.txt"), "Second file");
    await writeFile(join(root, "c.txt"), "Another preview");
    await page.goto("/");
    await waitForWorkbench(page);
    const workspace = await page.evaluate(async root =>
      (await import("/tests/explorer-menu-target.fixture.ts")).create(root), root);
    try {
      const tree = page.getByRole("tree", { name: "Explorer", exact: true });
      const first = tree.getByRole("treeitem", { name: "a.txt", exact: true });
      const second = tree.getByRole("treeitem", { name: "b.txt", exact: true });
      await first.click({ modifiers: ["ControlOrMeta"] });
      await second.click({ modifiers: ["ControlOrMeta"] });
      await expect(tree.getByRole("treeitem", { selected: true })).toHaveCount(2);
      const beside = destination === "side";
      const mac = await page.evaluate(() => navigator.platform.includes("Mac"));
      await tree.press(beside ? "Control+Enter" : mac ? "Meta+ArrowDown" : "Enter");
      const group = page.locator(".dv-groupview").filter({ has: page.getByRole("tab", { name: "a.txt" }) });
      await expect(group.getByRole("tab", { name: "b.txt" })).toBeVisible();
      await expect(group.locator('[data-tab-panel-id="primary"]')).toHaveCount(beside ? 0 : 1);
      await expect(group.locator(".view-lines:visible")).toHaveText("Second file");
      await tree.getByRole("treeitem", { name: "c.txt", exact: true }).click();
      await expect(group.getByRole("tab", { name: "c.txt" })).toBeVisible();
      await expect(group.getByRole("tab", { name: /[abc]\.txt/ })).toHaveCount(3);
      await first.click({ button: "right" });
      await page.getByRole("menuitem", { name: "Open to the Side", exact: true }).click();
      await expect(page.getByRole("tab", { name: "a.txt" })).toHaveCount(2);
      await expect(page.getByRole("tab", { name: "b.txt" })).toHaveCount(1);
    } finally {
      await page.evaluate(async created =>
        (await import("/tests/explorer-menu-target.fixture.ts")).remove(created), workspace);
    }
  });
}

test("clicking an Explorer file opens its contents in the active editor tab", async ({
  page,
}, testInfo) => {
  const root = testInfo.outputPath("explorer-preview");
  const browserErrors = await captureBrowserErrors(page);
  await mkdir(root, { recursive: true });
  await writeFile(join(root, "preview.txt"), "Read from the file on disk");
  await writeFile(join(root, "beside.txt"), "Read from a second file");
  await page.goto("/");
  await waitForWorkbench(page);
  await page.getByRole("button", { name: "Files", exact: true }).click();
  const workspace = await page.evaluate(
    async (root) => (await import("/tests/workbench-workspace.fixture.ts")).createFileWorkspace(root),
    root,
  );
  try {
    const explorer = page.getByRole("tree", { name: "Explorer", exact: true });
    const preview = explorer.getByRole("treeitem", { name: "preview.txt", exact: true });
    const tabs = page.getByRole("tab", { name: "preview.txt", exact: true });
    await preview.click();
    await expect(tabs).toHaveAttribute("aria-selected", "true");
    const panel = page.getByRole("tabpanel", { name: "preview.txt", exact: true });
    await expect(panel.locator(".view-lines")).toHaveText("Read from the file on disk");
    await preview.click({ modifiers: ["Alt"] });
    await expect(tabs).toHaveCount(2);
    await expect(panel).toHaveCount(2);
    await expect(explorer).toBeFocused();
    const file = explorer.getByRole("treeitem", { name: "beside.txt", exact: true });
    await file.click({ modifiers: ["Alt"] });
    const beside = page.getByRole("tabpanel", { name: "beside.txt", exact: true });
    await expect(beside.locator(".view-lines")).toHaveText("Read from a second file");
    await expect(panel).toBeVisible();
    expect((await beside.boundingBox())!.x).toBeGreaterThan((await panel.boundingBox())!.x);
    await expect(explorer).toBeFocused();
    await file.click({ modifiers: ["Alt"] });
    await expect(page.getByRole("tab", { name: "beside.txt", exact: true })).toHaveCount(1);
    await expect(explorer).toBeFocused();
  } finally {
    await page.evaluate(
      async (workspace) =>
        (await import("/tests/workbench-workspace.fixture.ts")).removeFileWorkspace(workspace),
      workspace,
    );
  }
  await expect(page.getByRole("treeitem", { name: /^explorer-preview,/ })).toHaveCount(0);
  expect(await browserErrors()).toEqual([]);
});
