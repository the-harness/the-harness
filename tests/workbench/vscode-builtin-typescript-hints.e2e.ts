import { existsSync, mkdirSync, mkdtempSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "./fixtures.ts";

const builtins = process.env.HARNESS_VSCODE_BUILTINS_DIR ?? process.env.HARNESS_VSCODE_EXTENSIONS_DIR;

test("official TypeScript inlay hints render once for the backing file and refresh with settings", async ({ page }) => {
  test.setTimeout(90_000);
  test.skip(!builtins || !existsSync(join(builtins, "typescript-language-features/package.json")), "Requires configured official TypeScript builtins");
  const artifacts = join(import.meta.dirname, "../../temp/artifacts");
  mkdirSync(artifacts, { recursive: true });
  const root = mkdtempSync(join(artifacts, "typescript-inlay-hints-"));
  try {
    writeFileSync(join(root, "tsconfig.json"), '{"compilerOptions":{"strict":true,"target":"ES2022"},"include":["*.ts"]}\n');
    const source = 'export function greet(name: string) { return "Hi " + name; }\nexport const message = greet("Ada");\n';
    writeFileSync(join(root, "main.ts"), source);
    await page.goto("/");
    await expect(page.getByText("Search commands", { exact: true })).toBeVisible();
    await expect(async () => {
      await page.evaluate(async (root) =>
        (await import("/tests/vscode-builtin-typescript-project.fixture.ts")).openProject(root), root);
    }).toPass();
    await page.evaluate(async () =>
      (await import("/tests/vscode-builtin-typescript-hints.fixture.ts")).configureHints(true));
    const hints = page.locator('.file-editor-view .view-lines span[class*="dyn-rule-"]');
    await expect(hints.filter({ hasText: /^name$/ })).toHaveCount(1, { timeout: 30_000 });
    await expect(hints.filter({ hasText: /^string$/ })).toHaveCount(2);
    await page.screenshot({ path: join(root, "inlay-hints.png") });
    expect(readFileSync(join(root, "main.ts"), "utf8")).toBe(source);
    await page.evaluate(async () =>
      (await import("/tests/vscode-builtin-typescript-hints.fixture.ts")).configureHints(false));
    await expect(hints.filter({ hasText: /^(name|string)$/ })).toHaveCount(0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
