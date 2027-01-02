import { expect, test } from "./component-fixtures.ts";

test("statusless sessions in SessionListService fall back to the default session icon instead of folder/file", async ({ page }) => {
  await page.goto("/tests/mount.html?entry=/tests/session-list-default-icon.fixture.ts");
  const tree = page.getByRole("tree", { name: "Sessions", exact: true });

  for (const id of ["session-active", "session-idle-parent", "session-idle-leaf"]) {
    const row = tree.locator(`[data-id="${id}"]`);
    const icon = row.locator(".vc-tree-node-icon");
    await expect(icon).toHaveClass(/i-codicon-comment/);
    await expect(icon).not.toHaveClass(/i-codicon-folder|i-codicon-file/);
  }
});
