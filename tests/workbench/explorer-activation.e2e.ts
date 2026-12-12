import { expect, test } from "./fixtures.ts";

const fixture = "/tests/explorer-activation.fixture.ts";

for (const action of ["New File", "New Folder"] as const) {
  for (const fail of [false, true]) {
    test(`Explorer ignores delayed ${action} ${fail ? "failure" : "success"} after away-and-back`, async ({ page }, testInfo) => {
      const root = testInfo.outputPath("root");
      await page.goto("/tests/explorer-activation.fixture.html");
      const { first, second } = await page.evaluate(async ({ fixture, root }) =>
        (await import(fixture)).mountExplorer(root), { fixture, root });
      const explorer = page.getByRole("tree", { name: "Explorer" });
      await expect(explorer.getByRole("treeitem").first()).toHaveAttribute("aria-expanded", "true");
      await page.getByRole("button", { name: action, exact: true }).click();
      const input = page.getByRole("textbox", { name: action === "New File" ? "New file name" : "New folder name" });
      await input.fill("nested/created");
      await input.press("Enter");
      await page.evaluate(async ({ fixture, second }) =>
        (await import(fixture)).switchWhileCreating(second), { fixture, second });
      await expect(input).toHaveCount(0);
      await page.evaluate(async ({ fixture, first }) =>
        (await import(fixture)).selectSession(first), { fixture, first });
      await page.getByRole("button", { name: "New File", exact: true }).click();
      const replacement = page.getByRole("textbox", { name: "New file name" });
      await replacement.fill("replacement");
      await page.evaluate(async ({ fixture, fail }) =>
        (await import(fixture)).finishCreate(fail), { fixture, fail });
      await expect(replacement).toHaveValue("replacement");
      await expect(replacement).toBeFocused();
      expect(await page.evaluate(async (fixture) => (await import(fixture)).uiState(), fixture)).toEqual({ tabs: 0, errors: [] });
      await expect(explorer.getByRole("treeitem", { name: /^nested/ }).and(page.locator('[aria-expanded="true"]'))).toHaveCount(0);
    });
  }
}

test("Explorer expands roots first encountered on revisit and preserves known collapsed roots", async ({ page }, testInfo) => {
  const root = testInfo.outputPath("known-root");
  const added = testInfo.outputPath("new-root");
  await page.goto("/tests/explorer-activation.fixture.html");
  const { first, second } = await page.evaluate(async ({ fixture, root }) =>
    (await import(fixture)).mountExplorer(root), { fixture, root });
  const explorer = page.getByRole("tree", { name: "Explorer" });
  const known = explorer.getByRole("treeitem", { name: /^known-root/ });
  await expect(known).toHaveAttribute("aria-expanded", "true");
  await page.getByRole("button", { name: "Collapse Folders" }).click();
  await page.evaluate(async ({ fixture, second }) =>
    (await import(fixture)).selectSession(second), { fixture, second });
  await page.evaluate(async ({ fixture, added }) =>
    (await import(fixture)).addFolder(added), { fixture, added });
  await page.evaluate(async ({ fixture, first }) =>
    (await import(fixture)).selectSession(first), { fixture, first });
  await expect(known).toHaveAttribute("aria-expanded", "false");
  await expect(explorer.getByRole("treeitem", { name: /^new-root/ })).toHaveAttribute("aria-expanded", "true");
  await expect(explorer.getByRole("treeitem", { name: /^added.txt/ })).toBeVisible();
});
