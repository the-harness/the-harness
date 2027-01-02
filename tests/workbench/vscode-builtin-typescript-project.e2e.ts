import { existsSync, mkdirSync, mkdtempSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "./fixtures.ts";

const builtins = process.env.HARNESS_VSCODE_BUILTINS_DIR ?? process.env.HARNESS_VSCODE_EXTENSIONS_DIR;

test("official TypeScript project command opens the active editor's tsconfig from the command palette", async ({ page }) => {
  test.setTimeout(90_000);
  test.skip(!builtins || !existsSync(join(builtins, "typescript-language-features/package.json")), "Requires configured official TypeScript builtins");
  const artifacts = join(import.meta.dirname, "../../temp/artifacts");
  mkdirSync(artifacts, { recursive: true });
  const root = mkdtempSync(join(artifacts, "typescript-project-command-"));
  try {
    const configuration = '{"compilerOptions":{"strict":true,"target":"ES2022"},"include":["*.ts"]}\n';
    writeFileSync(join(root, "tsconfig.json"), configuration);
    writeFileSync(join(root, "main.ts"), 'export const message = "hello";\n');
    await page.goto("/");
    await expect(page.getByText("Search commands", { exact: true })).toBeVisible();
    await expect(async () => {
      await page.evaluate(async (root) =>
        (await import("/tests/vscode-builtin-typescript-project.fixture.ts")).openProject(root), root);
    }).toPass();
    const state = () => page.evaluate(async () =>
      (await import("/tests/vscode-builtin-typescript-project.fixture.ts")).editorState());
    await expect.poll(state, { timeout: 30_000 }).toMatchObject({ file: join(root, "main.ts"), viewColumn: 1, editorLangId: "typescript", isManagedFile: true });
    await page.getByRole("button", { name: "Open command palette", exact: true }).click();
    await page.getByRole("combobox", { name: "Search commands", exact: true }).fill(">TypeScript: Go to Project Configuration");
    await page.getByRole("option", { name: /TypeScript: Go to Project Configuration/ }).click();
    await expect.poll(state, { timeout: 30_000 }).toMatchObject({ file: join(root, "tsconfig.json") });
    await expect(page.locator(".dv-tab").filter({ hasText: "tsconfig.json" })).toBeVisible();
    await expect.poll(async () => {
      const current = await state();
      return current.editorLangId === current.language && current.editorLangId !== "typescript";
    }).toBe(true);
    expect(readFileSync(join(root, "tsconfig.json"), "utf8")).toBe(configuration);
    await page.screenshot({ path: join(root, "project-command.png") });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
