import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "./fixtures.ts";

for (const [platform, shortcut] of [["MacIntel", "⌘S"], ["Linux x86_64", "Ctrl+S"]]) {
  test(`dirty editor save button shows the ${platform} shortcut`, async ({ page }, testInfo) => {
    const artifacts = join(import.meta.dirname, "../../temp/artifacts/editor-ux");
    await mkdir(artifacts, { recursive: true });
    const root = await mkdtemp(join(artifacts, "save-shortcut-"));
    await writeFile(join(root, "sample.txt"), "original");
    await page.addInitScript((platform) => {
      Object.defineProperty(navigator, "platform", { get: () => platform });
    }, platform);
    await page.goto("/");
    await expect(page.getByRole("button", { name: "Open command palette" })).toBeVisible();
    await page.evaluate(async (root) =>
      (await import("/tests/vscode-builtin-languages.fixture.ts")).openWorkspace(root), root,
    );
    await page.evaluate(async (path) =>
      (await import("/tests/vscode-builtin-languages.fixture.ts")).openDocument(path),
      join(root, "sample.txt"),
    );
    const lines = page.locator(".file-editor-monaco .view-line");
    await expect(lines).toHaveText("original");
    await lines.click();
    await page.keyboard.insertText("edited");
    const save = page.getByRole("button", { name: `Save (${shortcut})`, exact: true });
    await page.screenshot({ path: testInfo.outputPath("save-shortcut.png") });
    await expect(save).toBeVisible();
    await save.click();
    await expect(page.getByText("Unsaved changes", { exact: true })).toHaveCount(0);
    await page.evaluate(async (root) =>
      (await import("/tests/app-workspace.fixture.ts")).removeRoots([root]), root,
    );
    await rm(root, { recursive: true, force: true });
  });
}
