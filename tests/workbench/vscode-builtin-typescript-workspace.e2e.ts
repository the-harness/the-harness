import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, test } from "./fixtures.ts";

const builtins = process.env.HARNESS_VSCODE_EXTENSIONS_DIR ?? process.env.HARNESS_VSCODE_BUILTINS_DIR;

test("official TypeScript project command and JSON picker survive a workspace switch with existing tabs", async ({ page }) => {
  test.setTimeout(150_000);
  test.skip(!builtins || !existsSync(join(builtins, "typescript-language-features/package.json")) || !existsSync(join(builtins, "json-language-features/package.json")), "Requires configured official TypeScript and JSON builtins");
  const artifacts = join(import.meta.dirname, "../../temp/artifacts");
  mkdirSync(artifacts, { recursive: true });
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Open command palette", exact: true })).toBeVisible();
  const state = () => page.evaluate(async () =>
    (await import("/tests/vscode-builtin-typescript-project.fixture.ts")).editorState());
  const open = (path: string) => page.evaluate(async (path) =>
    (await import("/tests/vscode-builtin-languages.fixture.ts")).openDocument(path), path);

  const roots: string[] = [];
  try {
    for (const phase of ["first", "switched"]) {
      const root = mkdtempSync(join(artifacts, `typescript-workspace-${phase}-`));
      roots.push(root);
    writeFileSync(join(root, "main.ts"), 'export const message = "workspace";\n');
    writeFileSync(join(root, "tsconfig.json"), '{"compilerOptions":{"strict":true},"include":["main.ts"]}\n');
    const json = join(root, "data.json");
    const schema = join(root, "schema.json");
    writeFileSync(json, '{"z":1,"a":2}\n');
    writeFileSync(schema, '{"type":"object","properties":{"a":{"type":"number"}}}\n');
    await page.evaluate(async (root) =>
      (await import("/tests/vscode-builtin-typescript-workspace.fixture.ts")).switchWorkspace(root), root);
    await expect.poll(() => page.evaluate(async (root) =>
      (await import("/tests/vscode-builtin-typescript-workspace.fixture.ts")).workspaceHostReady(root), root), { timeout: 30_000 }).toBe(true);
    await open(join(root, "main.ts"));
    await expect.poll(state, { timeout: 30_000 }).toMatchObject({ file: join(root, "main.ts"), editorLangId: "typescript", isManagedFile: true });
    await page.getByRole("button", { name: "Open command palette", exact: true }).click();
    await page.getByRole("combobox", { name: "Search commands", exact: true }).fill(">TypeScript: Go to Project Configuration");
    await page.getByRole("option", { name: /TypeScript: Go to Project Configuration/ }).click();
    await expect.poll(state, { timeout: 30_000 }).toMatchObject({ file: join(root, "tsconfig.json") });

    await open(json);
    await page.evaluate(async () =>
      (await import("/tests/vscode-builtin-typescript-workspace.fixture.ts")).command("json.sort"));
    await page.evaluate(async ({ uri, schema }) =>
      (await import("/tests/vscode-builtin-typescript-workspace.fixture.ts")).command("_json.showAssociatedSchemaList", { uri, schemas: [schema] }),
      { uri: pathToFileURL(json).href, schema: pathToFileURL(schema).href });
    const option = page.getByRole("option").filter({ hasText: pathToFileURL(schema).href });
    await expect(option).toBeVisible();
    await option.click();
    await expect.poll(state, { timeout: 15_000 }).toMatchObject({ file: schema });
    await page.screenshot({ path: join(root, "project-and-schema.png") });
    }
  } finally {
    for (const root of roots) rmSync(root, { recursive: true, force: true });
  }
});
