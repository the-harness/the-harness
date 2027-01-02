import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "./fixtures.ts";

test("F2 matches rename selectors against the file editor backing document", async ({ page }) => {
  test.setTimeout(120_000);
  const artifacts = join(import.meta.dirname, "../../temp/artifacts");
  mkdirSync(artifacts, { recursive: true });
  const root = mkdtempSync(join(artifacts, "rename-selector-"));
  try {
    const workspace = join(root, "workspace");
    const extensions = join(root, "extensions");
    const extension = join(extensions, "rename");
    mkdirSync(workspace);
    mkdirSync(extension, { recursive: true });
    const path = join(workspace, "symbol.txt");
    writeFileSync(path, "symbol\n");
    writeFileSync(join(extension, "package.json"), JSON.stringify({
      publisher: "fixture", name: "rename-selector", version: "1.0.0", main: "./index.cjs",
      activationEvents: ["onCommand:fixture.renameReady"],
    }));
    writeFileSync(join(extension, "index.cjs"), String.raw`
  const v = require("vscode");
  exports.activate = ({ subscriptions }) => {
    subscriptions.push(v.commands.registerCommand("fixture.renameReady", () => true));
    for (const [selector, placeholder] of [
      [{ scheme: "file", pattern: "**/symbol.txt" }, "backing document"],
      [{ scheme: "other" }, "wrong scheme"],
      [{ scheme: "file", pattern: "**/other.txt" }, "wrong pattern"],
    ]) subscriptions.push(v.languages.registerRenameProvider(selector, {
      prepareRename(document) {
        if (document.uri.scheme !== "file" || !document.uri.path.endsWith("/symbol.txt"))
          throw new Error("Wrong backing document");
        return { range: new v.Range(0, 0, 0, 6), placeholder };
      },
      provideRenameEdits() { throw new Error("Rename must remain a query until accepted"); },
    }));
  };
  `);
    await page.goto("/");
    await expect(page.getByRole("button", { name: "Open command palette" })).toBeVisible();
    await page.evaluate(async ({ workspace, extensions, path }) => {
      const fixture = await import("/tests/vscode-virtual-workbench.fixture.ts");
      await fixture.scanAndOpen(workspace, extensions, true);
      await (await import("/tests/vscode-builtin-languages.fixture.ts")).openDocument(path);
    }, { workspace, extensions, path });
    await expect.poll(() => page.evaluate(async () => {
      const fixture = await import("/tests/vscode-virtual-workbench.fixture.ts");
      const host = fixture.activeHost();
      if (!host) return false;
      try { return await fixture.execute(host, "fixture.renameReady", []); }
      catch (error) { return String(error); }
    }), { timeout: 30_000 }).toBe(true);
    await page.evaluate(async () =>
      (await import("/tests/vscode-builtin-languages.fixture.ts")).position(1, 3),
    );
    await page.keyboard.press("F2");
    const input = page.locator(".rename-box input");
    await expect(input).toBeVisible();
    await expect(input).toHaveValue("backing document");
    await page.keyboard.press("Escape");
    await expect(input).toBeHidden();
    expect(await page.evaluate(async () =>
      (await import("/tests/vscode-builtin-languages.fixture.ts")).editorState().text,
    )).toBe("symbol\n");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
