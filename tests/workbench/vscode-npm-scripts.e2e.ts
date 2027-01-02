import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "./fixtures.ts";

const extensionsDirectory = process.env.HARNESS_VSCODE_EXTENSIONS_DIR ??
  "/Applications/Visual Studio Code.app/Contents/Resources/app/extensions";

test("official npm tree runs labeled inline actions and keeps them out of context menus", async ({ page }) => {
  test.setTimeout(90_000);
  test.skip(!existsSync(join(extensionsDirectory, "npm/package.json")), "Official npm bundle is not installed");
  const artifacts = join(import.meta.dirname, "../../temp/artifacts");
  mkdirSync(artifacts, { recursive: true });
  const root = mkdtempSync(join(artifacts, "npm-tree-actions-"));
  try {
    const installed = join(root, "extensions");
    const project = join(root, "project");
    mkdirSync(installed);
    mkdirSync(project);
    symlinkSync(join(extensionsDirectory, "npm"), join(installed, "npm"));
    writeFileSync(join(project, "package.json"), JSON.stringify({
      name: "npm-tree-fixture",
      scripts: { fixture: "node -e \"require('fs').writeFileSync('RAN_NPM','ok')\"" },
    }, null, 2));
    await page.goto("/", { waitUntil: "domcontentloaded" });
    await expect(page.getByRole("button", { name: "Open command palette" })).toBeVisible();
    await expect.poll(() => page.evaluate(async () =>
      (await import("/tests/vscode-npm-scripts.fixture.ts")).workspaceReady(),
    )).toBe(true);
    await page.evaluate(async ({ project, installed }) => {
      (await import("/tests/vscode-npm-scripts.fixture.ts")).configureNpm();
      await (await import("/tests/vscode-virtual-workbench.fixture.ts")).scanAndOpen(project, installed, true);
      await (await import("/tests/vscode-builtin-languages.fixture.ts")).refreshContributions();
    }, { project, installed });
    await expect.poll(() => page.evaluate(async () =>
      (await import("/tests/vscode-virtual-workbench.fixture.ts")).activeHost(),
    )).toBeTruthy();
    await expect(async () => page.evaluate(async (project) => {
      await (await import("/tests/vscode-builtin-languages.fixture.ts")).openDocument(`${project}/package.json`);
    }, project)).toPass({ timeout: 30_000 });
    await page.getByRole("button", { name: "Explorer", exact: true }).click();
    const tree = page.locator('[data-tree-view="npm"]');
    const row = tree.locator(".ext-tree-node").filter({ has: page.locator(".ext-tree-label", { hasText: /^fixture$/ }) });
    await expect(row).toBeVisible();
    await row.hover();
    const actions = row.getByRole("group", { name: "Actions for fixture", exact: true });
    await expect(actions.getByRole("button", { name: "Debug", exact: true })).toBeVisible();
    await row.locator(".ext-tree-row").focus();
    await page.keyboard.press("Tab");
    await expect(actions.getByRole("button", { name: "Run", exact: true })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect.poll(() => existsSync(join(project, "RAN_NPM"))).toBe(true);
    unlinkSync(join(project, "RAN_NPM"));
    await row.click({ button: "right" });
    await expect(page.getByRole("menuitem", { name: "Run", exact: true })).toHaveCount(1);
    await expect(page.getByRole("menuitem", { name: "Debug", exact: true })).toHaveCount(1);
    await page.getByRole("menuitem", { name: "Run", exact: true }).click();
    await expect.poll(() => existsSync(join(project, "RAN_NPM"))).toBe(true);
    await tree.getByRole("button", { name: "Refresh", exact: true }).click();
    await expect(row).toBeVisible();
    await row.click({ button: "right" });
    await page.getByRole("menuitem", { name: "Open", exact: true }).first().click();
    await expect(page.getByRole("button", { name: "Close package.json", exact: true })).toBeVisible();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("official npm folder action runs the selected subdirectory script", async ({ page }) => {
  test.setTimeout(90_000);
  page.setDefaultTimeout(12_000);
  test.skip(!existsSync(join(extensionsDirectory, "npm/package.json")), "Official npm bundle is not installed");
  const artifacts = join(import.meta.dirname, "../../temp/artifacts");
  mkdirSync(artifacts, { recursive: true });
  const root = mkdtempSync(join(artifacts, "npm-folder-actions-"));
  try {
    const installed = join(root, "extensions");
    const project = join(root, "project");
    const nested = join(project, "nested");
    mkdirSync(installed);
    mkdirSync(nested, { recursive: true });
    symlinkSync(join(extensionsDirectory, "npm"), join(installed, "npm"));
    writeFileSync(join(project, "package.json"), JSON.stringify({ name: "npm-folder-fixture" }));
    writeFileSync(join(nested, "package.json"), JSON.stringify({
      scripts: { nested: "node -e \"require('fs').writeFileSync('RAN_NESTED','ok')\"" },
    }, null, 2));
    await page.goto("/", { waitUntil: "domcontentloaded" });
    await expect(page.getByRole("button", { name: "Open command palette" })).toBeVisible();
    await expect.poll(() => page.evaluate(async () =>
      (await import("/tests/vscode-npm-scripts.fixture.ts")).workspaceReady(),
    )).toBe(true);
    await page.evaluate(async ({ project, installed }) => {
      (await import("/tests/vscode-npm-scripts.fixture.ts")).configureNpm(true);
      await (await import("/tests/vscode-virtual-workbench.fixture.ts")).scanAndOpen(project, installed, true);
      await (await import("/tests/vscode-builtin-languages.fixture.ts")).refreshContributions();
    }, { project, installed });
    await expect.poll(() => page.evaluate(async () =>
      (await import("/tests/vscode-virtual-workbench.fixture.ts")).activeHost(),
    )).toBeTruthy();
    await expect(async () => page.evaluate(async (project) => {
      await (await import("/tests/vscode-builtin-languages.fixture.ts")).openDocument(`${project}/package.json`);
    }, project)).toPass({ timeout: 30_000 });
    await page.getByRole("button", { name: "Files", exact: true }).click();
    const folder = page.locator(".files-panel").getByText("nested", { exact: true });
    await folder.click({ button: "right" });
    await page.getByRole("menuitem", { name: "Run NPM Script in Folder...", exact: true }).click();
    const picker = page.getByRole("dialog", { name: "Select an item" });
    await picker.getByRole("option", { name: "nested - nested", exact: true }).click();
    await expect.poll(() => existsSync(join(nested, "RAN_NESTED"))).toBe(true);
    expect(existsSync(join(project, "RAN_NESTED"))).toBe(false);
    await page.evaluate(async () => (await import("/tests/vscode-npm-scripts.fixture.ts")).configureNpm(false));
    await folder.click({ button: "right" });
    await expect(page.getByRole("menuitem", { name: "Run NPM Script in Folder...", exact: true })).toHaveCount(0);
    await page.keyboard.press("Escape");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
