import { expect, test } from "./component-fixtures.ts";

test("keyboard navigation keeps the focused conversation row actions visible", async ({ page }) => {
  await page.goto("/tests/mount.html?entry=/tests/conversation-tree-action-focus.fixture.ts");
  const tree = page.getByRole("tree", { name: "Conversations", exact: true });
  await expect(tree).toBeVisible();
  await page.keyboard.press("Tab");
  await expect(tree).toBeFocused();
  await page.keyboard.press("ArrowDown");

  const row = tree.getByRole("treeitem", { name: /^Second conversation\b/ });
  const actions = row.getByRole("toolbar", { name: "Actions for Second conversation" });
  const rename = actions.getByRole("button", { name: "Rename conversation" });
  const remove = actions.getByRole("button", { name: "Delete conversation" });
  await expect(rename).toBeVisible();
  await page.keyboard.press("Tab");
  await expect(rename).toBeFocused();
  await expect(actions).toBeVisible();
  await page.keyboard.press("ArrowRight");
  await expect(remove).toBeFocused();
  await expect(actions).toBeVisible();
});
