import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "./fixtures.ts";

const extensionsDirectory = process.env.HARNESS_VSCODE_EXTENSIONS_DIR ??
  "/Applications/Visual Studio Code.app/Contents/Resources/app/extensions";

test("official npm script hover matches the real file editor and respects its configuration", async ({ page }) => {
  test.setTimeout(90_000);
  test.skip(!existsSync(join(extensionsDirectory, "npm/package.json")), "Official npm bundle is not installed");
  const artifacts = join(import.meta.dirname, "../../temp/artifacts");
  mkdirSync(artifacts, { recursive: true });
  const root = mkdtempSync(join(artifacts, "npm-hover-"));
  try {
    const installed = join(root, "extensions");
    const project = join(root, "project");
    mkdirSync(installed);
    mkdirSync(project);
    symlinkSync(join(extensionsDirectory, "npm"), join(installed, "npm"));
    const contents = JSON.stringify({ scripts: { fixture: "node -v", other: "node -v" } }, null, 2);
    writeFileSync(join(project, "package.json"), contents);
    writeFileSync(join(project, "other.json"), contents);
    await page.goto("/", { waitUntil: "domcontentloaded" });
    await expect(page.getByRole("button", { name: "Open command palette" })).toBeVisible();
    await page.evaluate(async ({ project, installed }) => {
      (await import("/tests/vscode-npm-hover.fixture.ts")).configureNpmHover(true);
      await (await import("/tests/vscode-virtual-workbench.fixture.ts")).scanAndOpen(project, installed, true);
      await (await import("/tests/vscode-builtin-languages.fixture.ts")).refreshContributions();
    }, { project, installed });
    await expect(async () => page.evaluate(async (project) => {
      await (await import("/tests/vscode-builtin-languages.fixture.ts")).openDocument(`${project}/package.json`);
    }, project)).toPass({ timeout: 30_000 });
    const script = page.locator(".view-line span").filter({ hasText: /^"fixture"$/ }).first();
    await script.hover();
    await expect(page.getByRole("link", { name: "Run Script", exact: true })).toBeVisible();
    await expect(page.getByRole("link", { name: "Debug Script", exact: true })).toBeVisible();
    await page.screenshot({ path: join(root, "script-hover.png") });
    await page.evaluate(async () => (await import("/tests/vscode-npm-hover.fixture.ts")).configureNpmHover(false));
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Close package.json", exact: true }).hover();
    await page.locator(".view-line span").filter({ hasText: /^"other"$/ }).first().hover();
    await expect(page.getByRole("link", { name: "Run Script", exact: true })).toHaveCount(0);
    await page.evaluate(async (project) => {
      (await import("/tests/vscode-npm-hover.fixture.ts")).configureNpmHover(true);
      await (await import("/tests/vscode-builtin-languages.fixture.ts")).openDocument(`${project}/other.json`);
    }, project);
    await script.hover();
    await expect(page.getByRole("link", { name: "Run Script", exact: true })).toHaveCount(0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
