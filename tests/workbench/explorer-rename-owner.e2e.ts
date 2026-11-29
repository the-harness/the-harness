import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";

test("renaming a file updates the Explorer selection in the session that started it", async ({
  page,
}, testInfo) => {
  const root = testInfo.outputPath("explorer-rename");
  await mkdir(root, { recursive: true });
  const original = join(root, "before.txt");
  await writeFile(original, "original file");
  await writeFile(join(root, "other.txt"), "another file");

  await page.goto("/tests/explorer-rename-owner.fixture.html");
  const { first, second } = await page.evaluate(
    async (root) => (await import("/tests/explorer-rename-owner.fixture.ts")).mountExplorer(root),
    root,
  );

  const explorer = page.getByRole("tree", { name: "Explorer" });
  const before = explorer.getByRole("treeitem", { name: /^before\.txt/ });
  const other = explorer.getByRole("treeitem", { name: /^other\.txt/ });
  const after = explorer.getByRole("treeitem", { name: /^after\.txt/ });
  const isDocumentLoaded = (path: string) =>
    page.evaluate(
      async (path) => (await import("/tests/explorer-rename-owner.fixture.ts")).isDocumentLoaded(path),
      path,
    );
  await before.click();
  await expect(before).toHaveAttribute("aria-selected", "true");
  await expect.poll(() => isDocumentLoaded(original)).toBe(true);

  await before.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Rename", exact: true }).click();
  const rename = page.getByRole("textbox", { name: "Rename to", exact: true });
  await rename.fill("after.txt");
  await rename.press("Enter");
  await page.evaluate(
    async (id) => (await import("/tests/explorer-rename-owner.fixture.ts")).switchWhileRenaming(id),
    second,
  );
  await other.click();
  await expect(other).toHaveAttribute("aria-selected", "true");

  await page.evaluate(async () =>
    (await import("/tests/explorer-rename-owner.fixture.ts")).finishRename(),
  );
  await expect.poll(() => isDocumentLoaded(join(root, "after.txt"))).toBe(true);
  await expect(after).toBeVisible();
  await expect(other).toHaveAttribute("aria-selected", "true");

  await page.evaluate(
    async (id) => (await import("/tests/explorer-rename-owner.fixture.ts")).selectSession(id),
    first,
  );
  await expect(after).toHaveAttribute("aria-selected", "true");
});
