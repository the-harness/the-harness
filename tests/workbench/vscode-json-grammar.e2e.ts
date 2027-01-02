import { existsSync } from "node:fs";
import { cp, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "./fixtures.ts";

test("opening JSON keeps its contributed grammar and typing rules after Monaco starts its JSON service", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const builtins =
    process.env.HARNESS_VSCODE_EXTENSIONS_DIR ??
    process.env.HARNESS_VSCODE_BUILTINS_DIR ??
    "/Applications/Visual Studio Code.app/Contents/Resources/app/extensions";
  test.skip(!existsSync(join(builtins, "json/package.json")), "Requires the installed JSON extension");
  const artifacts = join(process.cwd(), "temp/artifacts");
  await mkdir(artifacts, { recursive: true });
  const root = await mkdtemp(join(artifacts, "json-grammar-"));
  try {
    const extensions = join(root, "extensions");
    await mkdir(extensions);
    await cp(join(builtins, "json"), join(extensions, "json"), { recursive: true });
    const path = join(root, "sample.json");
    await writeFile(path, '{"answer":42}');

    await page.goto("/");
    await expect(page.getByRole("button", { name: "Open command palette" })).toBeVisible({
      timeout: 60_000,
    });
    await page.evaluate(
      async (root) => (await import("/tests/workbench-workspace.fixture.ts")).createFileWorkspace(root),
      root,
    );
    await page.evaluate(
      async ({ extensions, root }) =>
        (await import("/tests/vscode-content-configuration-app.fixture.ts")).load(extensions, root),
      { extensions, root },
    );
    await page.evaluate(
      async (path) => (await import("/tests/vscode-builtin-languages.fixture.ts")).openDocument(path),
      path,
    );
    const editor = page.getByRole("tabpanel", { name: "sample.json" }).locator(".monaco-editor");
    await expect(editor).toBeVisible();
    await page.evaluate(async () =>
      (await import("/tests/vscode-builtin-languages.fixture.ts")).formatActiveJson(),
    );
    const state = () =>
      page.evaluate(async () => (await import("/tests/vscode-builtin-languages.fixture.ts")).editorState());

    expect((await state()).text).toContain('"answer": 42');
    expect((await state()).scopes.some((scope) => scope.startsWith("source.json "))).toBe(true);
    await page.evaluate(async () =>
      (await import("/tests/vscode-builtin-languages.fixture.ts")).position(2, 1),
    );
    await page.keyboard.press("Shift+Digit9");
    expect((await state()).text.split("\n")[1]).toMatch(/^\(\)/);

    const removed = await page.evaluate(async () =>
      (await import("/tests/vscode-content-refresh.fixture.ts")).removeExtension("vscode.json"),
    );
    expect(removed).toBe(true);
    await expect.poll(async () => (await state()).scopes).toContain("string.key.json");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
