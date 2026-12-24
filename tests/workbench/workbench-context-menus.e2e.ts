import { mkdir } from "node:fs/promises";
import { mockTerminalTransport } from "./terminal-transport.ts";
import { expect, test, waitForWorkbench } from "./fixtures.ts";

test("panel menus show Output beside Terminal and hide the correct region", async ({ page }) => {
  const terminal = {
    id: "panel-menu-terminal", title: "Panel shell", cwd: "/workspace", pid: 1,
    cols: 80, rows: 24, exited: false, exitCode: null,
  };
  await mockTerminalTransport(page, { list: () => [terminal] });
  const mount = Promise.withResolvers<void>();
  await page.route(/\/TerminalPanel\.vue(?:\?|$)/, async (route) => {
    await mount.promise;
    await route.continue();
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Toggle bottom panel", exact: true }).click();
  await page.getByRole("heading", { name: "Terminal", exact: true }).click({ button: "right" });
  const menu = page.getByRole("menu", { name: "View actions", exact: true });
  const output = menu.getByRole("menuitemcheckbox", { name: "Output", exact: true });
  try {
    await expect(output).toHaveAttribute("aria-checked", "false");
  } finally {
    mount.resolve();
  }
  await expect(page.getByRole("button", { name: "Panel shell", exact: true })).toBeVisible();
  await expect(menu).toBeVisible();
  await output.click();
  const outputTab = page.getByRole("tab", { name: "Output", exact: true });
  await expect(outputTab).toBeVisible();
  await expect(page.getByRole("tab", { name: "Terminal", exact: true })).toBeVisible();
  await outputTab.click({ button: "right" });
  await expect(output).toHaveAttribute("aria-checked", "true");
  await menu.getByRole("menuitem", { name: "Hide Panel", exact: true }).click();
  await expect(page.locator('[data-workbench-part="below"]')).toHaveJSProperty("inert", true);
  await expect(page.locator('[data-workbench-part="below"]')).not.toBeInViewport();
  await expect(page.getByRole("button", { name: "Toggle bottom panel", exact: true })).toHaveAttribute("aria-pressed", "false");
});

test("title and view headers expose layout actions from mouse and keyboard", async ({ page }) => {
  await mockTerminalTransport(page, { list: () => [] });
  await page.goto("/");
  await waitForWorkbench(page);
  const toggle = page.getByRole("button", { name: "Toggle workspace panel", exact: true });
  if (await toggle.getAttribute("aria-pressed") !== "true") await toggle.click();
  const filesButton = page.getByRole("button", { name: "Files", exact: true });
  if (await filesButton.getAttribute("aria-expanded") !== "true") await filesButton.click();
  const files = page.getByRole("heading", { name: "Files", exact: true });
  await expect(files).toBeVisible();
  await toggle.click();
  await expect(files).toBeHidden();
  await toggle.focus();
  await toggle.press("Shift+F10");
  const menu = page.getByRole("menu", { name: "Title Bar actions", exact: true });
  await expect(menu.getByRole("menuitemcheckbox", { name: "Primary Side Bar", exact: true })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(toggle).toBeFocused();

  await page.locator(".titlebar").click({ button: "right", position: { x: 10, y: 10 } });
  await menu.getByRole("menuitemcheckbox", { name: "Secondary Side Bar", exact: true }).click();
  await expect(files).toBeVisible();
  await files.click({ button: "right" });
  const viewMenu = page.getByRole("menu", { name: "View actions", exact: true });
  await expect(viewMenu.getByRole("menuitemcheckbox", { name: "Files", exact: true })).toHaveAttribute("aria-checked", "true");
  await viewMenu.getByRole("menuitem", { name: "Hide Secondary Side Bar", exact: true }).click();
  await expect(page.locator('[data-workbench-part="right"]')).toHaveJSProperty("inert", true);
  await expect(page.locator('[data-workbench-part="right"]')).not.toBeInViewport();
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
});

test("the view menu opens the current workspace's Files tree after a workspace change", async ({
  page,
}, testInfo) => {
  const root = testInfo.outputPath("menu-project");
  await mkdir(root, { recursive: true });
  await page.goto("/");
  await waitForWorkbench(page);
  const toggle = page.getByRole("button", { name: "Toggle workspace panel", exact: true });
  if (await toggle.getAttribute("aria-pressed") !== "true") await toggle.click();
  const outline = page.getByRole("button", { name: "Outline", exact: true });
  if (await outline.getAttribute("aria-expanded") !== "true") await outline.click();
  const workspace = await page.evaluate(async (root) =>
    (await import("/tests/workbench-workspace.fixture.ts")).createFileWorkspace(root), root);
  try {
    const heading = page.getByRole("heading", { name: "Outline", exact: true });
    const menu = page.getByRole("menu", { name: "View actions", exact: true });
    const files = menu.getByRole("menuitemcheckbox", { name: "Files", exact: true });
    await heading.click({ button: "right" });
    if (await files.getAttribute("aria-checked") === "true") {
      await files.click();
      await heading.click({ button: "right" });
    }
    await expect(files).toHaveAttribute("aria-checked", "false");
    await files.click();
    const tree = page.getByRole("tree", { name: "Explorer", exact: true });
    await expect(tree.getByRole("treeitem", { name: /^menu-project\b/ })).toBeVisible();
  } finally {
    await page.evaluate(async (workspace) =>
      (await import("/tests/workbench-workspace.fixture.ts")).removeFileWorkspace(workspace), workspace);
  }
});

test("status bar choices remain reachable after hiding an item and survive reload", async ({ page }) => {
  await page.goto("/");
  const bar = page.getByLabel("Status Bar", { exact: true });
  await bar.click({ button: "right", position: { x: 80, y: 10 } });
  const connection = bar.getByRole("button", { name: "Harness connection", exact: true });
  const choice = page.getByRole("menuitemcheckbox", { name: "Harness Connection", exact: true });
  await expect(choice).toHaveAttribute("aria-checked", "true");
  await choice.click();
  await expect(connection).toBeHidden();
  await page.reload();
  await expect(connection).toBeHidden();
  await bar.focus();
  await bar.press("Shift+F10");
  await expect(choice).toHaveAttribute("aria-checked", "false");
  await choice.click();
  await expect(connection).toBeVisible();
  await bar.press("Shift+F10");
  await expect(choice).toHaveAttribute("aria-checked", "true");
  await page.keyboard.press("Escape");
  await expect(bar).toBeFocused();
});
