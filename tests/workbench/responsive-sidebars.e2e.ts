import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, primaryActivityBar, test, type Page } from "./fixtures.ts";
import { captureBrowserErrors } from "../helpers/browser-errors.ts";

const primary = (page: Page) => page.getByRole("button", { name: "Toggle primary sidebar", exact: true });
const auxiliary = (page: Page) => page.getByRole("button", { name: "Toggle workspace panel", exact: true });
const composer = (page: Page) => page.getByRole("textbox", { name: "Message Harness", exact: true });
const primaryPane = (page: Page) => page.getByRole("region", { name: "Sessions", exact: true });
const auxiliaryPane = (page: Page) => page.getByRole("region", { name: "Files", exact: true });

async function open(page: Page) {
  await page.goto("/");
  await page.getByRole("button", { name: "Open command palette", exact: true }).click();
  const search = page.getByRole("combobox", { name: "Search commands", exact: true });
  await search.fill(">New conversation");
  await search.press("Enter");
  await expect(composer(page)).toBeVisible();
}

async function resize(page: Page, width: number) {
  await page.setViewportSize({ width, height: 900 });
}

async function expectInside(page: Page) {
  await expect.poll(() => page.locator(".dv-groupview:visible, .workbench-view-part:visible").evaluateAll((groups) => {
    return groups.filter((group) => !group.closest('[inert]')).every((group) => {
      const bounds = group.getBoundingClientRect();
      return bounds.x >= -1 && bounds.right <= innerWidth + 1;
    });
  })).toBe(true);
}

test("resizing hides auxiliary then primary and restores widths without stealing editor focus", async ({ page }) => {
  await open(page);
  await expect(primary(page)).toHaveAttribute("aria-pressed", "true");
  await expect(auxiliary(page)).toHaveAttribute("aria-pressed", "true");
  const leftWidth = (await primaryPane(page).boundingBox())!.width;
  const rightWidth = (await auxiliaryPane(page).boundingBox())!.width;
  await composer(page).fill("Keep my draft");
  await resize(page, 700);
  await expect(primary(page)).toHaveAttribute("aria-pressed", "true");
  await expect(auxiliary(page)).toHaveAttribute("aria-pressed", "false");
  await expectInside(page);
  await resize(page, 390);
  await expect(primary(page)).toHaveAttribute("aria-pressed", "false");
  await expect(auxiliary(page)).toHaveAttribute("aria-pressed", "false");
  await expect(composer(page)).toBeFocused();
  await expectInside(page);
  await resize(page, 1440);
  await expect(primary(page)).toHaveAttribute("aria-pressed", "true");
  await expect(auxiliary(page)).toHaveAttribute("aria-pressed", "true");
  await expect.poll(async () => (await primaryPane(page).boundingBox())!.width).toBeCloseTo(leftWidth, 0);
  await expect.poll(async () => (await auxiliaryPane(page).boundingBox())!.width).toBeCloseTo(rightWidth, 0);
  await expect(composer(page)).toBeFocused();
  await expect(composer(page)).toHaveValue("Keep my draft");
});

test("manual closing survives resizing and reload while automatic hiding does not become permanent", async ({ page }) => {
  await open(page);
  await primary(page).click();
  await resize(page, 390);
  await expect(auxiliary(page)).toHaveAttribute("aria-pressed", "false");
  await expect.poll(() => page.evaluate(() =>
    localStorage.getItem("harness.layout.v2") !== null &&
      JSON.parse(localStorage.getItem("harness:core:ui-primary-sidebar") ?? "null")?.active?.[0] === null,
  )).toBe(true);
  await page.reload();
  await expect(composer(page)).toBeVisible();
  await expect(primary(page)).toHaveAttribute("aria-pressed", "false");
  await expect(auxiliary(page)).toHaveAttribute("aria-pressed", "false");
  await resize(page, 1440);
  await expect(primary(page)).toHaveAttribute("aria-pressed", "false");
  await expect(auxiliary(page)).toHaveAttribute("aria-pressed", "true");
});

test("narrow first load keeps both sidebar controls usable and Escape returns to the editor", async ({ page }) => {
  await resize(page, 390);
  await open(page);
  await expect(composer(page)).toBeVisible();
  await expect(primary(page)).toHaveAttribute("aria-pressed", "false");
  await expect(auxiliary(page)).toHaveAttribute("aria-pressed", "false");
  await composer(page).fill("Narrow draft");
  await primary(page).click();
  await expect(primaryPane(page)).toBeVisible();
  await expect(composer(page)).not.toBeInViewport();
  await expectInside(page);
  await page.keyboard.press("Escape");
  await expect(composer(page)).toBeFocused();
  await expect(composer(page)).toHaveValue("Narrow draft");
  await auxiliary(page).click();
  await expect(page.getByRole("button", { name: "Files", exact: true })).toBeVisible();
  await expectInside(page);
  await auxiliary(page).click();
  await expect(composer(page)).toBeVisible();
  await resize(page, 1440);
  await expect(primary(page)).toHaveAttribute("aria-pressed", "true");
  await expect(auxiliary(page)).toHaveAttribute("aria-pressed", "false");
});

test("a deliberate auxiliary open takes priority without reopening on one-pixel oscillation", async ({ page }) => {
  await open(page);
  await resize(page, 700);
  await expect(auxiliary(page)).toHaveAttribute("aria-pressed", "false");
  await auxiliary(page).click();
  await expect(auxiliary(page)).toHaveAttribute("aria-pressed", "true");
  await expect(primary(page)).toHaveAttribute("aria-pressed", "false");
  for (const width of [701, 700, 701, 700]) {
    await resize(page, width);
    await expect(auxiliary(page)).toHaveAttribute("aria-pressed", "true");
    await expect(primary(page)).toHaveAttribute("aria-pressed", "false");
  }
  await expectInside(page);
  await resize(page, 1440);
  await expect(primary(page)).toHaveAttribute("aria-pressed", "true");
  await expect(auxiliary(page)).toHaveAttribute("aria-pressed", "true");
});

test("restoring a sidebar requires spare space beyond the collapse boundary", async ({ page }) => {
  await open(page);
  await resize(page, 757);
  await expect(auxiliary(page)).toHaveAttribute("aria-pressed", "false");
  for (const width of [758, 759, 758, 789]) {
    await resize(page, width);
    await expect(auxiliary(page)).toHaveAttribute("aria-pressed", "false");
  }
  await resize(page, 790);
  await expect(auxiliary(page)).toHaveAttribute("aria-pressed", "true");
  await expectInside(page);
});

test("auto hiding a focused tree returns focus to the editor and widening does not take it back", async ({ page }) => {
  await open(page);
  await composer(page).fill("Focus stays here");
  const tree = page.getByRole("tree", { name: "Sessions", exact: true });
  await tree.focus();
  await resize(page, 390);
  await expect(primary(page)).toHaveAttribute("aria-pressed", "false");
  await expect(composer(page)).toBeFocused();
  await resize(page, 1440);
  await expect(tree).toBeVisible();
  await expect(composer(page)).toBeFocused();
});

test("moving hidden primary to the right preserves visibility and logical collapse priority", async ({ page }) => {
  await open(page);
  await resize(page, 390);
  await expect(primary(page)).toHaveAttribute("aria-pressed", "false");
  await primaryActivityBar(page).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Move Primary Side Bar Right", exact: true }).click();
  await expect(primary(page)).toHaveAttribute("aria-pressed", "false");
  await expect(auxiliary(page)).toHaveAttribute("aria-pressed", "false");
  await resize(page, 700);
  await expect(primary(page)).toHaveAttribute("aria-pressed", "true");
  await expect(auxiliary(page)).toHaveAttribute("aria-pressed", "false");
  expect((await primaryPane(page).boundingBox())!.x).toBeGreaterThan((await composer(page).boundingBox())!.x);
  await expectInside(page);
});

test("activity bar positions recalculate actual available width", async ({ page }) => {
  await open(page);
  await resize(page, 757);
  await expect(auxiliary(page)).toHaveAttribute("aria-pressed", "false");
  await resize(page, 770);
  await expect(auxiliary(page)).toHaveAttribute("aria-pressed", "false");
  const title = page.getByRole("heading", { name: "Sessions", exact: true });
  const bounds = (await title.boundingBox())!;
  await page.mouse.click(bounds.x + 10, bounds.y + bounds.height / 2, { button: "right" });
  await page.getByRole("menuitem", { name: "Activity Bar Position", exact: true }).hover();
  await page.getByRole("menuitemradio", { name: "Top", exact: true }).click();
  await expect(auxiliary(page)).toHaveAttribute("aria-pressed", "true");
  await expectInside(page);
});

test("bottom panel remains visible when horizontal sidebars collapse", async ({ page }) => {
  await open(page);
  await page.getByRole("button", { name: "Toggle bottom panel", exact: true }).click();
  const terminal = page.getByRole("region", { name: "Terminal", exact: true });
  await expect(terminal).toBeVisible();
  await resize(page, 390);
  await expect(terminal).toBeVisible();
  await expect(primary(page)).toHaveAttribute("aria-pressed", "false");
  await expect(auxiliary(page)).toHaveAttribute("aria-pressed", "false");
  await expectInside(page);
});

test("user sidebar width survives temporary full-width opening and closing", async ({ page }) => {
  await open(page);
  const bounds = (await primaryPane(page).boundingBox())!;
  await page.mouse.move(bounds.x + bounds.width, bounds.y + bounds.height / 2);
  await page.mouse.down();
  await page.mouse.move(bounds.x + bounds.width + 70, bounds.y + bounds.height / 2, { steps: 12 });
  await page.mouse.up();
  await expect.poll(async () => (await primaryPane(page).boundingBox())!.width).toBeGreaterThan(300);
  const preferredWidth = (await primaryPane(page).boundingBox())!.width;
  await resize(page, 390);
  await primary(page).click();
  await expect(primaryPane(page)).toBeVisible();
  await primary(page).click();
  await expect(composer(page)).toBeVisible();
  await resize(page, 1440);
  await primary(page).click();
  await expect.poll(async () => (await primaryPane(page).boundingBox())!.width).toBeCloseTo(preferredWidth, 0);
});

test("choosing a conversation returns from the temporary sidebar and dismissing a menu does not", async ({ page }) => {
  await open(page);
  await page.evaluate(async () =>
    (await import("/tests/workbench-workspace.fixture.ts")).persistActiveSession({ send: false }));
  await resize(page, 390);
  await primary(page).click();
  const selected = page.getByRole("tree", { name: "Sessions", exact: true }).getByRole("treeitem", { selected: true });
  await selected.click({ button: "right" });
  await expect(page.getByRole("menu")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toBeHidden();
  await expect(primaryPane(page)).toBeVisible();
  await selected.click();
  await expect(composer(page)).toBeFocused();
  await expect(primaryPane(page)).toHaveAttribute("inert", "");
  await expect(primaryPane(page)).not.toBeInViewport();
});

test("narrow reload preserves the last active editor column and original minimum widths", async ({ page }, testInfo) => {
  const root = testInfo.outputPath("responsive-reload");
  await mkdir(root, { recursive: true });
  await writeFile(join(root, "notes.txt"), "Reload layout file");
  await open(page);
  const workspace = await page.evaluate(async (root) => {
    const fixture = await import("/tests/workbench-workspace.fixture.ts");
    const created = fixture.createFileWorkspace(root);
    fixture.activateWorkspace(created.workspaceId);
    fixture.launchSession({ prompt: "", workspaceId: created.workspaceId });
    await fixture.persistActiveSession();
    return created;
  }, root);
  try {
    await page.getByRole("treeitem", { name: "notes.txt", exact: true }).click();
    const notes = page.getByRole("tab", { name: "notes.txt", exact: true });
    await expect(notes).toBeVisible();
    await notes.click({ button: "right" });
    await page.getByRole("menuitem", { name: "Move into New Group", exact: true }).press("ArrowRight");
    await page.getByRole("menuitem", { name: "Right", exact: true }).click();
    await expect(composer(page)).toBeVisible();
    await notes.click();
    await resize(page, 320);
    await expect(notes).toBeInViewport();
    await expect(composer(page)).not.toBeInViewport();
    await expectInside(page);
    await primary(page).click();
    await expect(primaryPane(page)).toBeVisible();
    await expect.poll(() => page.evaluate(() => {
      const activeId = JSON.parse(localStorage.getItem("harness:core:ui-workspace:local") ?? "{}").activeWorkspaceId ?? "default";
      const layout = JSON.parse(localStorage.getItem(`harness:workspace:${activeId}:core:ui-workbench:editor-layout`) ?? "null");
      const find = (node: any): any => node.type === "branch"
        ? node.data.map(find).find(Boolean)
        : node.data.views.includes("primary") ? node.data : undefined;
      const leaves = (node: any): any[] => node.type === "branch" ? node.data.flatMap(leaves) : [node.data];
      const groups = layout?.editor && leaves(layout.editor.grid.root);
      return layout?.editor && find(layout.editor.grid.root)?.minimumWidth === 300 &&
        layout.lastEditor === groups.find((group: any) => group.views.some((id: string) => layout.editor.panels[id]?.title === "notes.txt"))?.id;
    })).toBe(true);
    await page.reload();
    await expect(notes).toBeInViewport();
    await expect(composer(page)).not.toBeInViewport();
    await expectInside(page);
    await resize(page, 1440);
    await expect(composer(page)).toBeVisible();
    await expect(notes).toBeVisible();
  } finally {
    await page.evaluate(async (created) =>
      (await import("/tests/workbench-workspace.fixture.ts")).removeFileWorkspace(created), workspace);
  }
});

test("choosing a file returns from the temporary workspace panel without losing the editor on resize", async ({ page }, testInfo) => {
  const errors = await captureBrowserErrors(page);
  const root = testInfo.outputPath("responsive-files");
  await mkdir(root, { recursive: true });
  await writeFile(join(root, "notes.txt"), "Keep this file open");
  await open(page);
  const workspace = await page.evaluate(async (root) => {
    const fixture = await import("/tests/workbench-workspace.fixture.ts");
    const created = fixture.createFileWorkspace(root);
    fixture.activateWorkspace(created.workspaceId);
    await fixture.launchSession({ prompt: "", workspaceId: created.workspaceId });
    return created;
  }, root);
  try {
    await page.getByRole("button", { name: "Files", exact: true }).click();
    await expect(page.getByRole("treeitem", { name: "notes.txt", exact: true })).toBeVisible();
    await resize(page, 390);
    await auxiliary(page).click();
    await page.getByRole("treeitem", { name: "notes.txt", exact: true }).click();
    const lines = page.locator(".file-editor-monaco:visible .view-lines");
    await expect(lines).toHaveText("Keep this file open");
    await expect(auxiliary(page)).toHaveAttribute("aria-pressed", "false");
    await expect(lines).toBeInViewport();
    await expect(auxiliaryPane(page)).not.toBeInViewport();
    for (const width of [320, 480, 600, 900, 1200, 1920, 390]) {
      await resize(page, width);
      await expect(lines).toHaveText("Keep this file open");
      await expectInside(page);
    }
    expect(await errors()).toEqual([]);
  } finally {
    await page.evaluate(async (created) =>
      (await import("/tests/workbench-workspace.fixture.ts")).removeFileWorkspace(created), workspace);
  }
});

test("closing the last editor still allows the remaining sidebar columns to fit", async ({ page }, testInfo) => {
  const root = testInfo.outputPath("responsive-close-last");
  await mkdir(root, { recursive: true });
  await writeFile(join(root, "notes.txt"), "Close me");
  await open(page);
  const workspace = await page.evaluate(async (root) => {
    const fixture = await import("/tests/workbench-workspace.fixture.ts");
    const created = fixture.createFileWorkspace(root);
    fixture.activateWorkspace(created.workspaceId);
    await fixture.launchSession({ prompt: "", workspaceId: created.workspaceId });
    return created;
  }, root);
  try {
    await page.getByRole("button", { name: "Files", exact: true }).click();
    await page.getByRole("treeitem", { name: "notes.txt", exact: true }).click();
    await expect(page.getByRole("tab", { name: "notes.txt", exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Close notes.txt", exact: true }).click();
    await expect(page.getByRole("tab", { name: "notes.txt", exact: true })).toHaveCount(0);
    await resize(page, 320);
    await expectInside(page);
    await expect(composer(page)).toBeInViewport();
    await expect(primaryPane(page)).toHaveAttribute("inert", "");
    await expect(primaryPane(page)).not.toBeInViewport();
    await expect(auxiliaryPane(page)).toHaveAttribute("inert", "");
    await expect(auxiliaryPane(page)).not.toBeInViewport();
    await resize(page, 1440);
    await expect(primaryPane(page)).toBeVisible();
    await expect(auxiliaryPane(page)).toBeVisible();
  } finally {
    await page.evaluate(async (created) =>
      (await import("/tests/workbench-workspace.fixture.ts")).removeFileWorkspace(created), workspace);
  }
});
