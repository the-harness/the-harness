import { existsSync, mkdirSync, mkdtempSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, expect } from "./fixtures.ts";

const builtins = process.env.HARNESS_VSCODE_EXTENSIONS_DIR ?? process.env.HARNESS_VSCODE_BUILTINS_DIR;
test.use({ webServerFromWorkspaceRoot: true });

test("official extension linter supplies when diagnostics and removes a redundant activation event through Quick Fix", async ({ page }) => {
  test.setTimeout(90_000);
  page.setDefaultTimeout(15_000);
  test.skip(!builtins || !existsSync(join(builtins, "extension-editing/package.json")), "Requires configured official extension-editing");
  const artifacts = join(import.meta.dirname, "../../temp/artifacts");
  mkdirSync(artifacts, { recursive: true });
  const root = mkdtempSync(join(artifacts, "package-linter-"));
  try {
    const file = join(root, "package.json");
    const manifest = {
      name: "audit", publisher: "audit", version: "1.0.0", engines: { vscode: "^1.75.0" },
      activationEvents: ["onCommand:audit.run"],
      contributes: { commands: [{ command: "audit.run", title: "Audit run", enablement: "audit && )" }] },
    };
    const text = JSON.stringify(manifest, null, 2);
    writeFileSync(file, text);
    await page.goto("/");
    await expect(page.getByRole("button", { name: "Open command palette", exact: true })).toBeVisible();
    await page.evaluate(async (root) => (await import("/tests/vscode-builtin-typescript-workspace.fixture.ts")).switchWorkspace(root), root);
    await expect.poll(() => page.evaluate(async (root) => (await import("/tests/vscode-builtin-typescript-workspace.fixture.ts")).workspaceHostReady(root), root), { timeout: 30_000 }).toBe(true);
    await page.evaluate(async (file) => (await import("/tests/vscode-builtin-languages.fixture.ts")).openDocument(file), file);
    const validation = await page.evaluate(async () =>
      (await import("/tests/vscode-extension-linter.fixture.ts")).validate(
        ["audit == value", "audit && )", "editorLangId =~ /^(typescript|javascript)$/", "audit = value", "resource == 'hello world'"],
      ));
    expect(validation).toEqual([
      [], [expect.objectContaining({ offset: 9, length: 1, errorMessage: expect.any(String) })],
      [], [expect.objectContaining({ offset: 6, length: 1, errorMessage: expect.any(String) })], [],
    ]);
    const markers = () => page.evaluate(async () => (await import("/tests/vscode-extension-linter.fixture.ts")).markers());
    const warning = "This activation event can be removed as VS Code generates these automatically from your package.json contribution declarations.";
    await expect.poll(markers, { timeout: 30_000 }).toEqual(expect.arrayContaining([
      expect.objectContaining({ message: warning, startLineNumber: 9 }),
      expect.objectContaining({ message: expect.stringContaining("Error parsing the when-clause:"), startLineNumber: 16, startColumn: 33 }),
    ]));
    await page.evaluate(async () => (await import("/tests/vscode-extension-linter.fixture.ts")).position(9, 10));
    await page.keyboard.press("ControlOrMeta+.");
    const action = page.getByText("Remove activation event", { exact: true });
    await expect(action).toBeVisible();
    await page.keyboard.press("Enter");
    await page.keyboard.press("ControlOrMeta+s");
    await expect.poll(() => JSON.parse(readFileSync(file, "utf8")).activationEvents).toEqual([]);
    await expect.poll(markers).not.toEqual(expect.arrayContaining([expect.objectContaining({ message: warning })]));
    expect(JSON.parse(readFileSync(file, "utf8")).contributes).toEqual(manifest.contributes);
    await page.screenshot({ path: join(root, "removed-and-saved.png") });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
