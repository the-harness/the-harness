import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "./fixtures.ts";

test("clicking an Explorer file opens its contents in the active editor tab", async ({
  page,
}, testInfo) => {
  const root = testInfo.outputPath("explorer-preview");
  await mkdir(root, { recursive: true });
  await writeFile(join(root, "preview.txt"), "Read from the file on disk");
  await page.goto("/");
  await expect(page.getByText("Search commands", { exact: true })).toBeVisible();
  const workspace = await page.evaluate(
    async (root) => (await import("/tests/workbench-workspace.fixture.ts")).createFileWorkspace(root),
    root,
  );
  try {
    const explorer = page.getByRole("tree", { name: "Explorer", exact: true });
    await explorer.getByRole("treeitem", { name: "preview.txt", exact: true }).click();
    await expect(page.getByRole("tab", { name: "preview.txt", exact: true })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    const panel = page.getByRole("tabpanel", { name: "preview.txt", exact: true });
    await expect(panel.locator(".view-lines")).toHaveText("Read from the file on disk");
  } finally {
    await page.evaluate(
      async (workspace) =>
        (await import("/tests/workbench-workspace.fixture.ts")).removeFileWorkspace(workspace),
      workspace,
    );
  }
});
