import { expect, test } from "./component-fixtures.ts";

test.beforeEach(async ({ page }) => {
  await page.goto("/tests/mount.html?entry=/tests/tree-classic.fixture.ts");
});

test("tree label activation, twisties and leaf gutters have distinct effects", async ({ page }) => {
  const tree = page.getByRole("tree");
  const folder = tree.locator('[data-id="ui"]');
  const file = tree.locator('[data-id="index"]');
  await file.locator(".vc-tree-twistie").click();
  await expect(page.locator("#opened")).toHaveText("index");
  await folder.locator(".vc-tree-twistie").click();
  await expect(page.locator("#selected")).toHaveText("index");
  await expect(page.locator("#opened")).toHaveText("index");
  await tree.press("Enter");
  await expect(folder).toHaveAttribute("aria-expanded", "true");
  await tree.press("ArrowRight");
  await tree.press("Space");
  await expect(file).toHaveAttribute("aria-selected", "true");
  await expect(page.locator("#opened")).toHaveText("index,ui,index");
  await tree.press("ControlOrMeta+ArrowLeft");
  await expect(tree.locator(".focused")).toHaveAttribute("data-id", "src");
  await expect(tree.locator('[aria-expanded="true"]')).toHaveCount(0);
  await tree.press("PageDown");
  await expect(tree.locator(".focused")).toHaveAccessibleName("lib/common");
});

test("tree select all grows from the focused branch and toggle selection keeps focus", async ({ page }) => {
  const tree = page.getByRole("tree");
  await tree.locator('[data-id="index"]').click();
  await tree.press("ControlOrMeta+a");
  await expect(page.locator("#selected")).toHaveText(/^index,panel,test,0,.*39$/);
  await tree.press("ControlOrMeta+a");
  await expect(page.locator("#selected")).toHaveText(/^ui,index,panel,test,0,.*39$/);
  await tree.press("ControlOrMeta+a");
  await expect(page.locator("#selected")).toHaveText(/^ui,index,panel,test,0,.*39,readme$/);
  await tree.press("ControlOrMeta+Shift+Enter");
  await expect(tree.locator(".focused")).toHaveAttribute("aria-selected", "false");
  await expect(page.locator("#opened")).toHaveText("index");
});

test("tree keyboard ranges keep separate selections and restart after type navigation", async ({ page }) => {
  const tree = page.getByRole("tree");
  await tree.locator('[data-id="src"]').locator(".vc-tree-label").click({ modifiers: ["ControlOrMeta"] });
  await tree.locator('[data-id="index"]').click({ modifiers: ["ControlOrMeta"] });
  await tree.press("Shift+ArrowDown");
  await expect(page.locator("#selected")).toHaveText("src,index,panel");
  await tree.press("Shift+ArrowUp");
  await expect(page.locator("#selected")).toHaveText("src,index");
  await tree.press("f");
  await tree.press("Shift+ArrowDown");
  await expect(page.locator("#selected")).toHaveText("0,1");
  await tree.press("Escape");
  await expect(tree.locator(".focused")).toHaveAttribute("data-id", "1");
  await tree.press("Escape");
  await expect(tree).not.toHaveAttribute("aria-activedescendant");
});

test("compact tree paths resolve selection and focus from any folder ID", async ({ page }) => {
  await page.getByRole("button", { name: "Select path" }).click();
  await page.getByRole("button", { name: "Focus path" }).click();
  const tree = page.getByRole("tree");
  await expect(tree).toBeFocused();
  const path = tree.getByRole("treeitem", { name: "lib/common" });
  await expect(path).toHaveAttribute("aria-selected", "true");
  await expect(path).toHaveClass(/focused/);
  await tree.press("ArrowRight");
  await expect(tree.locator(".focused")).toHaveAccessibleName("types.ts");
  await tree.press("ArrowLeft");
  await expect(path).toHaveClass(/focused/);
});

for (const mode of ["virtual", "auto"]) {
  test(`sticky tree rows preserve identity and reveal their source with ${mode} height`, async ({ page }) => {
    if (mode === "auto") await page.goto("/tests/mount.html?entry=/tests/tree-classic.fixture.ts&auto");
    const tree = page.getByRole("tree");
    const src = tree.locator('[data-id="src"]');
    const ui = tree.locator('[data-id="ui"]');
    const viewport = page.locator(mode === "auto" ? ".host" : ".vc-tree-viewport");
    const originalId = await ui.getAttribute("id");
    await viewport.evaluate((el) => { el.scrollTop = 440; });
    await expect(tree.locator(".sticky")).toHaveCount(2);
    await expect(ui).toHaveAttribute("id", originalId!);
    const y = (await viewport.boundingBox())!.y;
    expect((await src.boundingBox())!.y).toBe(y);
    expect((await ui.boundingBox())!.y).toBe(y + 22);
    await ui.locator(".vc-tree-label").click();
    await expect.poll(() => viewport.evaluate((el) => el.scrollTop)).toBe(0);
    await expect(ui).toHaveAttribute("aria-expanded", "true");
    await expect(ui).toHaveAttribute("aria-selected", "true");
    await expect(page.locator("#opened")).toBeEmpty();
    await viewport.evaluate((el) => { el.scrollTop = 440; });
    await expect(ui).toHaveClass(/sticky/);
    await ui.locator(".vc-tree-twistie").click();
    await expect(ui).toHaveAttribute("aria-expanded", "false");
    await expect(tree.locator(".sticky")).toHaveCount(0);
    await expect(tree).toHaveAttribute("aria-activedescendant", originalId!);
  });
}

test("an empty tree that already has keyboard focus adopts the first loaded row", async ({ page }) => {
  await page.goto("/tests/mount.html?entry=/tests/tree-classic.fixture.ts&empty");
  const tree = page.getByRole("tree");
  await tree.focus();
  await expect(tree).not.toHaveAttribute("aria-activedescendant");
  await page.getByRole("button", { name: "Load", exact: true }).dispatchEvent("click");
  await expect(tree.locator(".focused")).toHaveAttribute("data-id", "src");
  await expect(tree).toBeFocused();
  await expect(page.locator("#selected")).toBeEmpty();
  await expect(page.locator("#opened")).toBeEmpty();
});

test("a content-height tree accounts for a resized section above it when revealing a row", async ({ page }) => {
  await page.goto("/tests/mount.html?entry=/tests/tree-classic.fixture.ts&auto");
  const tree = page.getByRole("tree");
  const host = page.locator(".host");
  await tree.focus();
  await host.evaluate(el => {
    const section = document.createElement("div");
    section.style.height = "88px";
    el.prepend(section);
  });
  await tree.press("End");
  const bounds = (await host.boundingBox())!;
  const last = tree.locator('[data-id="types"]');
  await expect(last).toHaveClass(/focused/);
  await expect.poll(async () => (await last.boundingBox())!.y).toBe(bounds.y + bounds.height - 22);
  await tree.press("Home");
  await expect.poll(async () => (await tree.locator(".focused").boundingBox())!.y).toBe(bounds.y);
});

test("tree find keeps the search box and the active result in the same scroll parent", async ({ page }) => {
  await page.goto("/tests/mount.html?entry=/tests/tree-classic.fixture.ts&auto");
  const tree = page.getByRole("tree");
  const bounds = (await page.locator(".host").boundingBox())!;
  await tree.press("F3");
  const input = page.getByRole("textbox", { name: "Find in tree" });
  await input.fill("File 39.ts");
  const match = tree.locator('[data-id="39"]');
  await expect(match).toHaveClass(/focused/);
  await expect(tree.locator(".sticky")).toHaveCount(2);
  const search = page.getByRole("search");
  expect((await search.boundingBox())!.y).toBe(bounds.y);
  const filter = page.getByRole("button", { name: "Filter", exact: true });
  await filter.click();
  await expect(tree.getByRole("treeitem")).toHaveCount(3);
  await filter.click();
  await expect(input).toBeFocused();
  await expect.poll(async () => (await match.boundingBox())!.y).toBe(bounds.y + bounds.height - 22);
  await input.press("Escape");
  await expect(tree).toBeFocused();
  await expect(match).toHaveClass(/focused/);
});

test("collapsing the tree while filtering clears both focus and selection", async ({ page }) => {
  const tree = page.getByRole("tree");
  await tree.locator('[data-id="index"]').click();
  await tree.press("F3");
  await page.getByRole("textbox", { name: "Find in tree" }).fill("Tree guide");
  await expect(tree.locator(".focused")).toHaveAttribute("data-id", "guide");
  await page.getByRole("button", { name: "Collapse all" }).click();
  await expect(page.getByRole("search")).toHaveCount(0);
  await expect(tree.locator('[aria-expanded="true"]')).toHaveCount(0);
  await expect(tree).not.toHaveAttribute("aria-activedescendant");
  await expect(page.locator("#selected")).toBeEmpty();
});

test("keyboard navigation reveals the focused tree row below sticky ancestors", async ({ page }) => {
  const tree = page.getByRole("tree");
  await tree.focus();
  await tree.press("PageDown");
  await tree.press("PageDown");
  await expect(tree.locator(".sticky")).toHaveCount(2);
  await tree.press("PageUp");
  const bounds = (await tree.boundingBox())!;
  expect((await tree.locator(".focused").boundingBox())!.y).toBe(bounds.y + 44);
  await tree.press("ArrowUp");
  expect((await tree.locator(".focused").boundingBox())!.y).toBe(bounds.y + 44);
  await tree.press("Home");
  await expect(tree.locator(".sticky")).toHaveCount(0);
  await expect(tree.locator(".focused")).toHaveAttribute("data-id", "src");
});

test("tree find navigates loaded matches without changing selection or expanding the provider", async ({ page }) => {
  const tree = page.getByRole("tree");
  await tree.locator('[data-id="index"]').click();
  await tree.press("F3");
  const input = page.getByRole("textbox", { name: "Find in tree" });
  await expect(input).toBeFocused();
  await input.fill("tree");
  await expect(page.getByRole("search").getByRole("status")).toHaveText("3 results");
  await expect(tree.locator(".focused .vc-tree-match")).toHaveText("Tree");
  await input.press("Enter");
  await expect(tree).toBeFocused();
  await tree.press("ArrowDown");
  await expect(tree.locator(".focused")).toHaveAttribute("data-id", "test");
  await tree.press("ArrowDown");
  await expect(tree.locator(".focused")).toHaveAttribute("data-id", "guide");
  await expect(tree.locator('[data-id="docs"]')).toHaveAttribute("aria-expanded", "true");
  await expect(page.locator("#selected")).toHaveText("index");
  await expect(page.locator("#opened")).toHaveText("index");
  await tree.press("Escape");
  await expect(input).toHaveCount(0);
  await expect(tree.locator('[data-id="docs"]')).toHaveAttribute("aria-expanded", "false");
  await expect(tree.locator(".focused")).toHaveAttribute("data-id", "docs");
  await expect(page.locator("#selected")).toHaveText("index");
});

test("tree find preserves manual navigation across model refresh and remembers recent queries", async ({ page }) => {
  const tree = page.getByRole("tree");
  await tree.press("F3");
  const input = page.getByRole("textbox", { name: "Find in tree" });
  await input.fill("tree");
  await input.press("ArrowDown");
  await tree.press("Alt+ArrowUp");
  await expect(tree.locator(".focused")).toHaveAttribute("data-id", "index");
  const refresh = page.getByRole("button", { name: "Refresh" });
  await refresh.click();
  await expect(refresh).toBeFocused();
  await expect(tree.locator(".focused")).toHaveAttribute("data-id", "index");
  await tree.press("F3");
  await input.fill("new query");
  await input.press("ArrowUp");
  await expect(input).toHaveValue("tree");
  await input.press("ArrowDown");
  await expect(input).toHaveValue("new query");
  await input.press("Escape");
  await expect(tree).toBeFocused();
});

test("tree filtering retains ancestors, recomputes sibling positions and restores focus", async ({ page }) => {
  const tree = page.getByRole("tree");
  await tree.locator('[data-id="index"]').click();
  await tree.press("ControlOrMeta+Alt+f");
  const input = page.getByRole("textbox", { name: "Find in tree" });
  await input.fill("tpv");
  await page.getByRole("button", { name: "Filter", exact: true }).click();
  await expect(input).toBeFocused();
  await expect(tree.getByRole("treeitem")).toHaveCount(3);
  const panel = tree.locator('[data-id="panel"]');
  await expect(panel).toHaveAttribute("aria-posinset", "1");
  await expect(panel).toHaveAttribute("aria-setsize", "1");
  await expect(panel.locator(".vc-tree-match")).toHaveText(["T", "P", "v"]);
  await page.getByRole("button", { name: "Fuzzy Match" }).click();
  await expect(tree.getByRole("treeitem")).toHaveCount(0);
  await expect(tree).not.toHaveAttribute("aria-activedescendant");
  await expect(input).toHaveAttribute("aria-invalid", "true");
  await expect(page.getByText("No results found.")).toBeVisible();
  await input.press("Escape");
  await expect(tree).toBeFocused();
  await expect(tree.locator(".focused")).toHaveAttribute("data-id", "index");
  await expect(page.locator("#selected")).toHaveText("index");
  await tree.press("F3");
  await expect(input).toHaveValue("tpv");
  await input.fill("lib/com");
  await expect(tree.getByRole("treeitem")).toHaveCount(1);
  await expect(tree.locator(".vc-tree-match")).toHaveText("lib/com");
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await expect(tree).toBeFocused();
  await expect(tree.locator(".focused")).toHaveAttribute("data-id", "common");
});

test("Tab only enters the focused row's controls and Escape returns to that row", async ({ page }) => {
  const tree = page.getByRole("tree");
  const panel = tree.locator('[data-id="panel"]');
  const checkbox = tree.getByRole("checkbox");
  const after = page.getByRole("button", { name: "Focus path" });
  await panel.click();
  await tree.press("ArrowDown");
  await tree.press("Tab");
  await expect(checkbox).toBeFocused();
  await checkbox.press("Space");
  await expect(checkbox).toBeChecked();
  await checkbox.press("Escape");
  await expect(tree).toBeFocused();
  await expect(tree.locator(".focused")).toHaveAttribute("data-id", "test");
  await tree.press("ArrowDown");
  await tree.press("Tab");
  await expect(after).toBeFocused();
  await after.press("Shift+Tab");
  await expect(tree).toBeFocused();
  await tree.press("ArrowUp");
  await tree.press("ArrowUp");
  await tree.press("Tab");
  await expect(panel.getByRole("button", { name: "Rename" })).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Tab");
  await expect(after).toBeFocused();
  await expect(page.locator("#opened")).toHaveText("panel");
});

test("sticky ancestors form a single Tab stop and keyboard reveal never opens the branch", async ({ page }) => {
  const tree = page.getByRole("tree");
  const src = tree.locator('[data-id="src"]');
  const ui = tree.locator('[data-id="ui"]');
  const viewport = tree.locator(".vc-tree-viewport");
  await tree.focus();
  await tree.press("PageDown");
  await tree.press("PageDown");
  await expect(tree.locator(".sticky[tabindex='0']")).toHaveCount(1);
  const top = await viewport.evaluate(el => el.scrollTop);
  await tree.press("Tab");
  await expect(src).toBeFocused();
  await src.press("ArrowDown");
  await expect(ui).toBeFocused();
  await ui.press("ArrowUp");
  await expect(src).toBeFocused();
  expect(await viewport.evaluate(el => el.scrollTop)).toBe(top);
  await src.press("ArrowRight");
  await ui.press("Enter");
  await expect(tree).toBeFocused();
  await expect(ui).toHaveAttribute("aria-expanded", "true");
  await expect(ui).toHaveAttribute("aria-selected", "true");
  await expect(tree.locator(".sticky")).toHaveCount(0);
  await expect(page.locator("#opened")).toBeEmpty();
  await tree.press("PageDown");
  await tree.press("PageDown");
  await tree.press("Tab");
  await src.press("ArrowRight");
  await ui.press("ArrowDown");
  await expect(tree).toBeFocused();
  await expect(tree.locator(".focused")).toHaveAttribute("data-id", "index");
  await expect(tree.locator(".focused")).toBeInViewport({ ratio: 1 });
});

test("paging out of the sticky path moves DOM focus with the active descendant", async ({ page }) => {
  const tree = page.getByRole("tree");
  await tree.press("PageDown");
  await tree.press("PageDown");
  await tree.press("Tab");
  await expect(tree.locator(".sticky.focused")).toBeFocused();
  await page.keyboard.press("PageDown");
  await expect(tree.locator(".sticky")).toHaveCount(2);
  await expect(tree).toBeFocused();
  const row = tree.locator(".focused");
  await expect(row).not.toHaveClass(/sticky/);
  await expect(tree).toHaveAttribute("aria-activedescendant", (await row.getAttribute("id"))!);
  await page.keyboard.press("ArrowDown");
  await expect(tree).toBeFocused();
  const viewport = await tree.boundingBox();
  const next = await row.boundingBox();
  expect(next!.y + next!.height).toBe(viewport!.y + viewport!.height);
});

test("drag feedback is local to one row and cannot move an ancestor into its own branch", async ({ page }) => {
  await page.goto("/tests/mount.html?entry=/tests/tree-classic.fixture.ts&drag");
  const tree = page.getByRole("tree");
  const ui = tree.locator('[data-id="ui"]');
  const index = tree.locator('[data-id="index"]');
  const panel = tree.locator('[data-id="panel"]');
  const dataTransfer = await page.evaluateHandle(() => new DataTransfer());
  const middle = async (row: typeof ui) => (await row.boundingBox())!.y + 11;
  await ui.dispatchEvent("dragstart", { dataTransfer });
  await index.dispatchEvent("dragover", { dataTransfer, clientY: await middle(index) });
  await expect(index).not.toHaveClass(/drag-/);
  await index.dispatchEvent("drop", { dataTransfer });
  await index.dispatchEvent("dragstart", { dataTransfer });
  await ui.dispatchEvent("dragover", { dataTransfer, clientY: await middle(ui) });
  await expect(ui).toHaveClass(/drag-inside/);
  await ui.dispatchEvent("dragleave", { dataTransfer });
  await expect(ui).not.toHaveClass(/drag-/);
  await panel.dispatchEvent("dragover", { dataTransfer, clientY: await middle(panel) - 7 });
  await expect(panel).toHaveClass(/drag-before/);
  await ui.dispatchEvent("drop", { dataTransfer });
  await expect(page.locator("#drops")).toBeEmpty();
  await index.dispatchEvent("dragstart", { dataTransfer });
  await panel.dispatchEvent("dragover", { dataTransfer, clientY: await middle(panel) + 7 });
  await expect(panel).toHaveClass(/drag-after/);
  await panel.dispatchEvent("drop", { dataTransfer });
  await expect(page.locator("#drops")).toHaveText("index:panel:after");
  await expect(tree.locator(".drag-after")).toHaveCount(0);
  await dataTransfer.dispose();
});

test("tree indentation and sticky limits apply per instance", async ({ page }) => {
  await page.goto("/tests/mount.html?entry=/tests/tree-classic.fixture.ts&wide&one-sticky");
  const tree = page.getByRole("tree");
  const viewport = tree.locator(".vc-tree-viewport");
  const firstGuide = tree.locator(".vc-tree-indent-guide").first();
  await expect(firstGuide).toHaveCSS("width", "40px");
  await expect(firstGuide).toHaveCSS("opacity", "1");
  await viewport.evaluate(el => { el.scrollTop = 400; });
  await expect(tree.locator(".sticky")).toHaveCount(1);
  await expect(tree.locator(".sticky")).toHaveAttribute("data-id", "src");
  await page.goto("/tests/mount.html?entry=/tests/tree-classic.fixture.ts&no-guides&no-sticky");
  await viewport.evaluate(el => { el.scrollTop = 400; });
  await expect(tree.locator('[data-id="src"]')).toHaveCount(0);
  await expect(tree.locator(".sticky, .vc-tree-indent-guide")).toHaveCount(0);
});
