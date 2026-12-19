import { expect, test } from "./fixtures.ts";

const evidence = process.env.HARNESS_UX_EVIDENCE;

test.beforeEach(async ({ page }) => {
  await page.goto("/tests/tree-focus.fixture.html");
});

test("Shift arrows extend and shrink a tree selection from its anchor", async ({ page }) => {
  const tree = page.getByRole("tree", { name: "Conversations", exact: true });
  const first = tree.getByRole("treeitem", { name: /^Conversation 1,/ });
  const second = tree.getByRole("treeitem", { name: /^Conversation 2,/ });
  const third = tree.getByRole("treeitem", { name: /^Conversation 3,/ });
  await first.click();
  await tree.press("Shift+ArrowDown");
  await tree.press("Shift+ArrowDown");
  if (evidence) await page.screenshot({ path: `${evidence}/tree-range.png` });
  await expect(first).toHaveAttribute("aria-selected", "true");
  await expect(second).toHaveAttribute("aria-selected", "true");
  await expect(third).toHaveAttribute("aria-selected", "true");
  await tree.press("Shift+ArrowUp");
  await expect(third).toHaveAttribute("aria-selected", "false");
  await expect(second).toHaveAttribute("aria-selected", "true");
});

test("tree composition key events preserve focus and selection", async ({ page }) => {
  const tree = page.getByRole("tree", { name: "Conversations", exact: true });
  const first = tree.getByRole("treeitem", { name: /^Conversation 1,/ });
  await first.click();
  for (const composition of [{ isComposing: true }, { keyCode: 229 }]) {
    await tree.dispatchEvent("keydown", { key: "ArrowDown", bubbles: true, ...composition });
    if (evidence) await page.screenshot({ path: `${evidence}/tree-composition.png` });
    await expect(tree).toHaveAttribute("aria-activedescendant", (await first.getAttribute("id"))!);
    await tree.dispatchEvent("keydown", { key: "Escape", bubbles: true, ...composition });
    await expect(first).toHaveAttribute("aria-selected", "true");
  }
});

test("repeating a tree typeahead character cycles matching rows", async ({ page }) => {
  const tree = page.getByRole("tree", { name: "Conversations", exact: true });
  await tree.focus();
  await tree.press("c");
  const first = tree.getByRole("treeitem", { name: /^Conversation 1,/ });
  await expect(tree).toHaveAttribute("aria-activedescendant", (await first.getAttribute("id"))!);
  await tree.press("c");
  const second = tree.getByRole("treeitem", { name: /^Conversation 2,/ });
  if (evidence) await page.screenshot({ path: `${evidence}/tree-typeahead.png` });
  await expect(tree).toHaveAttribute("aria-activedescendant", (await second.getAttribute("id"))!);
});
