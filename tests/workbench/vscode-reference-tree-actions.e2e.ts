import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { captureBrowserErrors } from "../helpers/browser-errors.ts";
import { expect, test } from "./fixtures.ts";

const extensionsDirectory = process.env.HARNESS_VSCODE_EXTENSIONS_DIR ??
  "/Applications/Visual Studio Code.app/Contents/Resources/app/extensions";

test("official reference tree context actions receive the selected tree element", async ({ page, context }) => {
  test.setTimeout(90_000);
  test.skip(!existsSync(join(extensionsDirectory, "references-view/package.json")), "Official reference bundle is not installed");
  const browserErrors = await captureBrowserErrors(page);
  const artifacts = join(import.meta.dirname, "../../temp/artifacts");
  mkdirSync(artifacts, { recursive: true });
  const root = mkdtempSync(join(artifacts, "reference-tree-actions-"));
  try {
    const installed = join(root, "extensions");
    mkdirSync(installed);
    for (const name of ["references-view", "typescript-language-features"])
      cpSync(join(extensionsDirectory, name), join(installed, name), { recursive: true });
    symlinkSync(join(extensionsDirectory, "node_modules"), join(installed, "node_modules"));
    writeFileSync(join(root, "main.ts"), "export function symbol() { return 42; }\nsymbol();\n");
    writeFileSync(join(root, "other.ts"), 'import {symbol} from "./main";\nsymbol();\n');
    writeFileSync(join(root, "tsconfig.json"), JSON.stringify({ compilerOptions: { strict: true }, include: ["*.ts"] }));
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.goto("/");
    await expect(page.getByRole("button", { name: "Open command palette" })).toBeVisible();
    await page.evaluate(async ({ root, installed }) => {
      await (await import("/tests/vscode-virtual-workbench.fixture.ts")).scanAndOpen(root, installed, true);
      await (await import("/tests/vscode-builtin-languages.fixture.ts")).refreshContributions();
    }, { root, installed });
    await expect.poll(() => page.evaluate(async () =>
      (await import("/tests/vscode-virtual-workbench.fixture.ts")).activeHost(),
    )).toBeTruthy();
    await expect(async () => page.evaluate(async (root) => {
      await (await import("/tests/vscode-builtin-languages.fixture.ts")).openDocument(`${root}/main.ts`);
    }, root)).toPass({ timeout: 30_000 });
    await page.evaluate(async () => (await import("/tests/vscode-builtin-languages.fixture.ts")).position(1, 18));
    await expect(async () => {
      await page.evaluate(async () => {
        await (await import("/tests/vscode-reference-tree-actions.fixture.ts")).execute("references-view.findReferences");
      });
      await expect(page.locator('[data-tree-view="references-view.tree"]').getByRole("treeitem", { name: /^other\.ts/ })).toBeVisible();
    }).toPass({ timeout: 30_000 });
    const refTree = page.locator('[data-tree-view="references-view.tree"]');
    await expect(refTree).toBeVisible();
    const other = refTree.getByRole("treeitem", { name: /^other\.ts/ });
    await other.click({ button: "right" });
    await page.getByRole("menuitem", { name: "Copy", exact: true }).click();
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toContain('other.ts\n');
    await other.click({ button: "right" });
    await expect(page.getByRole("menuitem", { name: "Dismiss", exact: true })).toHaveCount(1);
    await page.keyboard.press("Escape");
    await other.hover();
    await other.getByRole("button", { name: "Dismiss", exact: true }).click();
    await expect(other).toHaveCount(0);
    expect(await browserErrors()).toEqual([]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
