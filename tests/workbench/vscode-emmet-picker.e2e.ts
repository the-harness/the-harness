import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "./fixtures.ts";

const builtins = process.env.HARNESS_VSCODE_EXTENSIONS_DIR ?? process.env.HARNESS_VSCODE_BUILTINS_DIR;
test.use({ webServerFromWorkspaceRoot: true });

test("official Emmet opens its filtered command picker and runs the selected edit", async ({ page }) => {
  test.setTimeout(120_000);
  test.skip(!builtins || !existsSync(join(builtins, "emmet/package.json")), "Set HARNESS_VSCODE_EXTENSIONS_DIR to the official VS Code extensions directory");
  const artifacts = join(import.meta.dirname, "../../temp/artifacts");
  mkdirSync(artifacts, { recursive: true });
  const root = mkdtempSync(join(artifacts, "emmet-picker-"));
  try {
    writeFileSync(join(root, "main.html"), "<div>hello</div>");
    await page.goto("/");
    await expect(page.getByRole("button", { name: "Open command palette", exact: true })).toBeVisible();
    await page.evaluate(async (root) => (await import("/tests/vscode-emmet-picker.fixture.ts")).open(root, "main.html", [6]), root);
    await expect.poll(async () => {
      try {
        await page.evaluate(async () => (await import("/tests/vscode-emmet-picker.fixture.ts")).execute("workbench.action.showEmmetCommands"));
      } catch (error) {
        if (!String(error).includes("Extension host not started")) throw error;
        return false;
      }
      return page.getByRole("combobox", {name: "Search commands"}).isVisible();
    }, {timeout:60_000}).toBe(true);
    const input = page.getByRole("combobox", { name: "Search commands" });
    await expect(input).toBeVisible();
    await expect(input).toHaveValue(">Emmet: ");
    const remove = page.getByRole("option", { name: "Emmet: Remove Tag", exact: true });
    await expect(remove).toBeVisible();
    await page.screenshot({path: join(root, "picker.png")});
    await page.evaluate(async () => (await import("/tests/vscode-emmet-picker.fixture.ts")).setReadonly(true));
    await expect(remove).toHaveCount(0);
    await page.evaluate(async () => (await import("/tests/vscode-emmet-picker.fixture.ts")).setReadonly(false));
    await expect(remove).toBeVisible();
    await remove.click();
    await expect(input).not.toBeVisible();
    await expect.poll(() => page.evaluate(async () => (await import("/tests/vscode-emmet-picker.fixture.ts")).observe())).toEqual({text: "hello", selections: [[1,1]]});
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
