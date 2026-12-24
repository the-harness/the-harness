import { expect, test, type Page } from "./fixtures.ts";

async function shot(page: Page, name: string) {
  if (process.env.HARNESS_UX_EVIDENCE) await page.screenshot({ path: `${process.env.HARNESS_UX_EVIDENCE}/${name}.png` });
}

test.beforeEach(async ({ page }) => {
  await page.goto("/tests/tree-interactions.fixture.html");
  await expect(page.getByRole("tree", { name: "Interaction review" })).toBeVisible();
});

test("tree typeahead starts at the first row when blank space cleared focus", async ({ page }) => {
  const tree = page.getByRole("tree", { name: "Interaction review" });
  await tree.locator(".vc-tree-viewport").click({ position: { x: 200, y: 240 } });
  await tree.press("a");
  await shot(page, "tree-typeahead-blank");
  await expect(tree).toHaveAttribute("aria-activedescendant", (await tree.locator('[data-id="apricot"]').getAttribute("id"))!);
});

test("tree range selection restarts at focus after its anchor is collapsed", async ({ page }) => {
  const tree = page.getByRole("tree", { name: "Interaction review" });
  await tree.locator('[data-id="child"]').click();
  await page.getByRole("button", { name: "Collapse branch", exact: true }).click();
  await tree.focus();
  await tree.press("Shift+ArrowDown");
  await shot(page, "tree-collapsed-range");
  await expect(tree.locator('[data-id="apricot"]')).toHaveAttribute("aria-selected", "false");
  await expect(tree.locator('[data-id="branch"]')).toHaveAttribute("aria-selected", "true");
  await expect(tree.locator('[data-id="berry"]')).toHaveAttribute("aria-selected", "true");
});

test("tree descriptions preserve a readable filename in a narrow row", async ({ page }) => {
  const row = page.locator('[data-id="description"]');
  await expect(row).toBeVisible();
  await shot(page, "tree-narrow-description");
  const label = await row.locator(".vc-tree-label").evaluate((element) => ({
    width: element.getBoundingClientRect().width,
    textWidth: element.scrollWidth,
  }));
  expect(label.width).toBeGreaterThanOrEqual(label.textWidth - 1);
});

test("tree descriptions participate in accessible names and hover titles", async ({ page }) => {
  const row = page.locator('[data-id="description"]');
  await shot(page, "tree-description-name");
  await expect(row).toHaveAccessibleName(/package\.json, \/a\/very\/long/);
  await expect(row.locator(".vc-tree-label-container")).toHaveAttribute("title", /package\.json.*workspace/s);
});

test("selected tree labels use the selection foreground while retaining badges", async ({ page }) => {
  const row = page.locator('[data-id="decoration"]');
  await row.click();
  await shot(page, "tree-selection-decoration");
  expect(await row.locator(".vc-tree-label").evaluate((element) => getComputedStyle(element).color)).toBe(await row.evaluate((element) => getComputedStyle(element).color));
  await expect(row.locator(".vc-tree-label-container")).toHaveAttribute("data-decoration", "M");
});

test("inline tree actions stay next to the right-hand badge", async ({ page }) => {
  const row = page.locator('[data-id="actions"]');
  await row.hover();
  const gap = await row.evaluate(el => {
    const label = el.querySelector(".vc-tree-resource")!;
    const actions = el.querySelector(".actions")!;
    return label.getBoundingClientRect().right - actions.getBoundingClientRect().right;
  });
  expect(gap).toBeGreaterThan(8);
  expect(gap).toBeLessThan(24);
});

test("tree row toolbars move between enabled actions with arrow keys", async ({ page }) => {
  const tree = page.getByRole("tree", { name: "Interaction review" });
  const row = page.locator('[data-id="actions"]');
  await row.click();
  await tree.press("Tab");
  const open = row.getByRole("button", { name: "Open row", exact: true });
  await expect(open).toBeFocused();
  await open.press("ArrowRight");
  await shot(page, "tree-action-arrows");
  const rename = row.getByRole("button", { name: "Rename row", exact: true });
  await expect(rename).toBeFocused();
  await rename.press("Home");
  await expect(open).toBeFocused();
  await open.press("End");
  await expect(rename).toBeFocused();
});

test("tree row toolbar Escape returns to its owning row", async ({ page }) => {
  const tree = page.getByRole("tree", { name: "Interaction review" });
  const row = page.locator('[data-id="actions"]');
  await row.click();
  await tree.press("Tab");
  await row.getByRole("button", { name: "Open row", exact: true }).press("Escape");
  await shot(page, "tree-action-escape");
  await expect(tree).toBeFocused();
  await expect(tree).toHaveAttribute("aria-activedescendant", (await row.getAttribute("id"))!);
});

test("tree action toolbar is one Tab stop", async ({ page }) => {
  const tree = page.getByRole("tree", { name: "Interaction review" });
  const row = page.locator('[data-id="actions"]');
  await row.click();
  await tree.press("Tab");
  await row.getByRole("button", { name: "Open row", exact: true }).press("Tab");
  await shot(page, "tree-action-tab");
  await expect(page.getByRole("button", { name: "Collapse branch", exact: true })).toBeFocused();
});

test("tree focus and selection follow separate list theme colors", async ({ page }) => {
  const tree = page.getByRole("tree", { name: "Interaction review" });
  await tree.evaluate((element) => {
    element.style.setProperty("--vscode-list-focusBackground", "#011020");
    element.style.setProperty("--vscode-list-focusForeground", "#fffefe");
    element.style.setProperty("--vscode-list-focusOutline", "#aa0022");
    element.style.setProperty("--vscode-list-focusAndSelectionOutline", "#bb0033");
    element.style.setProperty("--vscode-list-inactiveFocusOutline", "#994411");
    element.style.setProperty("--vscode-list-hoverForeground", "#77ccbb");
  });
  const selected = tree.locator('[data-id="decoration"]');
  const focused = tree.locator('[data-id="description"]');
  await selected.click();
  await expect(selected).toHaveCSS("outline-color", "rgb(187, 0, 51)");
  expect(await selected.locator(".vc-tree-resource").evaluate((label) =>
    getComputedStyle(label, "::after").color === getComputedStyle(label).color,
  )).toBe(true);
  await page.getByRole("button", { name: "Collapse branch", exact: true }).focus();
  await expect(selected).toHaveCSS("outline-style", "dotted");
  await expect(selected).toHaveCSS("outline-color", "rgb(153, 68, 17)");
  await tree.evaluate((element) => element.style.setProperty("--vscode-contrastActiveBorder", "#11aa33"));
  await expect(selected).toHaveCSS("outline-color", "rgb(17, 170, 51)");
  await tree.press("ArrowUp");
  await expect(focused).toHaveCSS("background-color", "rgb(1, 16, 32)");
  await expect(focused).toHaveCSS("color", "rgb(255, 254, 254)");
  await expect(focused).toHaveCSS("outline-color", "rgb(170, 0, 34)");
  await expect(focused.locator(".vc-tree-description")).toHaveCSS("opacity", "1");
  await expect(selected).toHaveAttribute("aria-selected", "true");
  const hovered = tree.locator('[data-id="apple"]');
  await hovered.hover();
  await expect(hovered).toHaveCSS("color", "rgb(119, 204, 187)");
});
