import { expect, test, waitForWorkbench } from "./fixtures.ts";

test("SCM context actions retain the provider and group target", async ({ page }) => {
  await page.goto("/");
  await waitForWorkbench(page);
  await page.evaluate(async () => (await import("/tests/scm-context-menus.fixture.ts")).install());
  const providers = page.locator(".scm-provider");
  const second = providers.filter({ hasText: "Second Repository" });
  const file = second.getByRole("treeitem", { name: /^file\.txt/ });
  await file.click({ button: "right" });
  const menu = page.getByRole("menu", { name: "Source Control actions", exact: true });
  await menu.getByRole("menuitem", { name: "Open", exact: true }).click();
  await expect.poll(() => page.evaluate(async () => (await import("/tests/scm-context-menus.fixture.ts")).calls())).toEqual(["Second"]);
  const tree = second.getByRole("tree");
  await expect(tree).toBeFocused();
  await expect(file).toHaveClass(/\bfocused\b/);
  await tree.press("ArrowLeft");
  await tree.press("Shift+F10");
  const collapse = menu.getByRole("menuitem", { name: "Collapse", exact: true });
  const focusedRow = tree.locator(".vc-tree-row.focused");
  await expect(collapse).toBeVisible();
  await expect(tree).not.toBeFocused();
  await expect(focusedRow).toHaveCSS("outline-style", "solid");
  await collapse.click();
  await expect(file).toBeHidden();
  await expect(providers.first().getByRole("treeitem", { name: /^file\.txt/ })).toBeVisible();
  await providers.first().getByRole("tree").focus();
  await expect(focusedRow).toHaveCSS("outline-style", "none");
  await tree.press("Shift+F10");
  await menu.getByRole("menuitem", { name: "Expand", exact: true }).click();
  await tree.press("ArrowDown");
  await tree.press("Shift+F10");
  await page.evaluate(async () => (await import("/tests/scm-context-menus.fixture.ts")).removeSecond());
  await expect(menu).toBeHidden();
});


test("replacing an SCM provider invalidates its menu even when an extension bypasses next", async ({ page }) => {
  await page.goto("/");
  await waitForWorkbench(page);
  await page.evaluate(async () => {
    const fixture = await import("/tests/scm-context-menus.fixture.ts");
    fixture.install();
    fixture.overrideResourceMenu();
  });
  const file = page.locator(".scm-provider").filter({ hasText: "Second Repository" })
    .getByRole("treeitem", { name: /^file\.txt/ });
  await file.click({ button: "right" });
  const menu = page.getByRole("menu", { name: "Source Control actions", exact: true });
  await expect(menu.getByRole("menuitem", { name: "Extension Action", exact: true })).toBeVisible();
  await page.evaluate(async () => (await import("/tests/scm-context-menus.fixture.ts")).replaceSecond());
  await expect(menu).toBeHidden();
  await expect.poll(() => page.evaluate(async () => (await import("/tests/scm-context-menus.fixture.ts")).calls())).toEqual([]);
  await file.click({ button: "right" });
  await menu.getByRole("menuitem", { name: "Extension Action", exact: true }).click();
  await expect.poll(() => page.evaluate(async () => (await import("/tests/scm-context-menus.fixture.ts")).calls())).toEqual(["Override"]);
});
