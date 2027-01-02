import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, expect } from "./fixtures.ts";

test("official declarative language rules survive later Monaco defaults in FileEditorView", async ({
  page,
}) => {
  test.setTimeout(90_000);
  const builtins =
    process.env.HARNESS_VSCODE_EXTENSIONS_DIR ??
    process.env.HARNESS_VSCODE_BUILTINS_DIR ??
    "/Applications/Visual Studio Code.app/Contents/Resources/app/extensions";
  test.skip(!existsSync(join(builtins, "python/package.json")), "Requires official VS Code builtins");
  const artifacts = join(process.cwd(), "temp/artifacts");
  mkdirSync(artifacts, { recursive: true });
  const root = mkdtempSync(join(artifacts, "language-priority-"));
  try {
    writeFileSync(join(root, "sample.py"), "");
    await page.goto("/");
    await expect(page.getByText("Search commands", { exact: true })).toBeVisible({ timeout: 30_000 });
    await page.evaluate(async ({ root, builtins }) => {
      const fixture = await import("/tests/vscode-builtin-languages.fixture.ts");
      await fixture.prepareContributions(builtins, root);
      await fixture.openDocument(root + "/sample.py");
    }, { root, builtins });
    await expect(page.locator(".file-editor-view .monaco-editor.focused")).toBeVisible();
    await page.evaluate(async () => {
      const fixture = await import("/tests/vscode-declarative-language-priority.fixture.ts");
      fixture.setup("python", "");
      fixture.lateDefault("python");
    });
    await page.keyboard.type('r"');
    const text = () => page.evaluate(async () =>
      (await import("/tests/vscode-declarative-language-priority.fixture.ts")).text(),
    );
    await expect.poll(text).toBe('r""');
    await page.evaluate(async () =>
      (await import("/tests/vscode-declarative-language-priority.fixture.ts")).setup("python", "sample"),
    );
    await page.keyboard.press("ControlOrMeta+/");
    await expect.poll(text).toBe("# sample");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
