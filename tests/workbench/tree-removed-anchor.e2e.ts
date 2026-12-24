import { expect, test, type Page } from "./fixtures.ts";

const evidence = process.env.HARNESS_UX_EVIDENCE;
test.setTimeout(60_000);
if (process.env.HARNESS_UX_NARROW) test.use({ viewport: { width: 360, height: 640 } });
async function shot(page: Page, name: string) {
  if (evidence) await page.screenshot({ path: `${evidence}/${name}.png` });
}

test("tree range selection recovers its anchor after the anchored file is removed", async ({ page }) => {
  await page.goto("/tests/tree-anchor.fixture.html");
  const tree = page.getByRole("tree", { name: "Project files", exact: true });
  await tree.getByRole("treeitem", { name: "Beta", exact: true }).click();
  await page.getByRole("button", { name: "Remove focused file", exact: true }).click();
  await tree.getByRole("treeitem", { name: "Delta", exact: true }).click({ modifiers: ["Shift"] });
  await shot(page, "tree-removed-anchor");
  await expect(tree.getByRole("treeitem", { name: "Alpha", exact: true })).toHaveAttribute("aria-selected", "false");
  await expect(tree.getByRole("treeitem", { name: "Gamma", exact: true })).toHaveAttribute("aria-selected", "true");
  await expect(tree.getByRole("treeitem", { name: "Delta", exact: true })).toHaveAttribute("aria-selected", "true");
});
