import { expect, test } from "./component-fixtures.ts";

test("tree typeahead starts a new search after explicit keyboard navigation", async ({ page }) => {
  await page.goto("/tests/mount.html?entry=/tests/tree-focus.fixture.ts");
  const tree = page.getByRole("tree", { name: "Conversations", exact: true });
  await tree.focus();
  await tree.press("c");
  await tree.press("Home");
  await tree.press("o");
  const other = tree.getByRole("treeitem", { name: "Other workspace", exact: true });
  await expect(other).toBeVisible();
  await expect(tree).toHaveAttribute("aria-activedescendant", (await other.getAttribute("id"))!);
});

test("tree right click survives losing focus while the context-menu key is held", async ({ page }) => {
  await page.goto("/tests/mount.html?entry=/tests/tree-focus.fixture.ts");
  const tree = page.getByRole("tree", { name: "Conversations", exact: true });
  await tree.focus();
  await tree.dispatchEvent("keydown", { key: "F10", keyCode: 121, shiftKey: true, bubbles: true });
  const after = page.getByRole("button", { name: "After tree", exact: true });
  await after.focus();
  await after.dispatchEvent("keyup", { key: "F10", keyCode: 121, shiftKey: true, bubbles: true });
  await tree.getByRole("treeitem", { name: /^Conversation 1,/ }).click({ button: "right" });
  await expect(page.getByLabel("Context menu requests", { exact: true })).toHaveText("1");
});

test("a composing menu keydown cannot open a tree context menu on keyup", async ({ page }) => {
  await page.goto("/tests/mount.html?entry=/tests/tree-focus.fixture.ts");
  const tree = page.getByRole("tree");
  await tree.focus();
  await tree.dispatchEvent("keydown", { key: "F10", keyCode: 229, shiftKey: true, bubbles: true });
  await tree.dispatchEvent("keyup", { key: "F10", keyCode: 121, shiftKey: true, bubbles: true });
  const requests = page.getByLabel("Context menu requests", { exact: true });
  await expect(requests).toHaveText("0");
  await tree.press("Shift+F10");
  await expect(requests).toHaveText("1");
});
