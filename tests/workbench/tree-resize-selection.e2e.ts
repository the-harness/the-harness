import { expect, test } from "./component-fixtures.ts";

test("a focused tree row remains visible when the tree becomes shorter", async ({ page }) => {
  await page.goto("/tests/mount.html?entry=/tests/tree-focus.fixture.ts");
  const tree = page.getByRole("tree", { name: "Conversations", exact: true });
  await tree.focus();
  await tree.press("ArrowDown");
  await tree.press("ArrowDown");
  await tree.press("ArrowDown");
  const row = tree.getByRole("treeitem", { name: /^Conversation 3,/ });
  const id = (await row.getAttribute("id"))!;
  await page.setViewportSize({ width: 1440, height: 500 });
  await expect(tree).toHaveCSS("height", "44px");
  await expect(tree).toHaveAttribute("aria-activedescendant", id);
  const box = (await row.boundingBox())!;
  const bounds = (await tree.boundingBox())!;
  expect(box.y).toBeGreaterThanOrEqual(bounds.y);
  expect(box.y + box.height).toBeLessThanOrEqual(bounds.y + bounds.height);
  await expect(tree).toBeFocused();
});

test("tree horizontal navigation updates the subsequent range selection anchor", async ({ page }) => {
  await page.goto("/tests/mount.html?entry=/tests/tree-focus.fixture.ts");
  const tree = page.getByRole("tree", { name: "Conversations", exact: true });
  await tree.getByRole("treeitem", { name: /^Conversation 3,/ }).click();
  await tree.press("ArrowLeft");
  await tree.press("Shift+ArrowDown");
  await expect(tree.getByRole("treeitem", { name: "Workspace", exact: true })).toHaveAttribute("aria-selected", "true");
  await expect(tree.getByRole("treeitem", { name: /^Conversation 1,/ })).toHaveAttribute("aria-selected", "true");
  await expect(tree.getByRole("treeitem", { name: /^Conversation 3,/ })).toHaveAttribute("aria-selected", "false");
});

