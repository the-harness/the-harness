import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "./fixtures.ts";

test("official TypeScript sort and remove imports apply source actions in FileEditorView", async ({ page }) => {
  test.setTimeout(120_000);
  const builtins = process.env.HARNESS_VSCODE_EXTENSIONS_DIR ?? process.env.HARNESS_VSCODE_BUILTINS_DIR;
  test.skip(!builtins || !existsSync(join(builtins, "typescript-language-features/package.json")), "Requires official VS Code TypeScript extension");
  const artifacts = join(import.meta.dirname, "../../temp/artifacts");
  mkdirSync(artifacts, { recursive: true });
  const root = mkdtempSync(join(artifacts, "source-actions-"));
  writeFileSync(join(root, "tsconfig.json"), JSON.stringify({ compilerOptions: { strict: true }, include: ["*.ts"] }));
  writeFileSync(join(root, "lib.ts"), "export const zebra = 1;\nexport const alpha = 2;\nexport const unused = 3;\n");
  writeFileSync(join(root, "sort.ts"), 'import { zebra, unused, alpha } from "./lib";\nconsole.log(zebra, alpha);\n');
  writeFileSync(join(root, "organize.ts"), 'import { zebra, unused, alpha } from "./lib";\nconsole.log(zebra, alpha);\n');
  writeFileSync(join(root, "remove.ts"), 'import { zebra, unused, alpha } from "./lib";\nconsole.log(zebra, alpha);\n');
  try {
    await page.goto("/");
    await expect(page.getByText("Search commands", { exact: true })).toBeVisible();
    await page.evaluate(async (root) => (await import("/tests/vscode-builtin-languages.fixture.ts")).openWorkspace(root), root);
    const text = () => page.evaluate(async () => (await import("/tests/vscode-source-actions.fixture.ts")).text());
    for (const [file, command, expected] of [
      ["sort.ts", "typescript.sortImports", 'import { alpha, unused, zebra } from "./lib";\nconsole.log(zebra, alpha);\n'],
      ["remove.ts", "typescript.removeUnusedImports", 'import { zebra, alpha } from "./lib";\nconsole.log(zebra, alpha);\n'],
      ["organize.ts", "organize", 'import { alpha, zebra } from "./lib";\nconsole.log(zebra, alpha);\n'],
    ]) {
      await page.evaluate(async (path) => (await import("/tests/vscode-builtin-languages.fixture.ts")).openDocument(path), join(root, file!));
      await expect(page.locator(".file-editor-view .monaco-editor.focused")).toBeVisible();
      await expect.poll(async () => {
        if (command === "organize") await page.keyboard.press("Shift+Alt+o");
        else await page.evaluate(async (id) => (await import("/tests/vscode-source-actions.fixture.ts")).command(id), command!);
        return text();
      }, { timeout: 40_000 }).toBe(expected);
      await page.keyboard.press("ControlOrMeta+s");
      await expect.poll(() => readFileSync(join(root, file!), "utf8")).toBe(expected);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
