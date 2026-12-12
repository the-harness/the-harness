import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "./fixtures.ts";

test("an editor rooted at the filesystem root can read and save its child file", async ({ page }) => {
  const artifacts = fileURLToPath(new URL("../../temp/artifacts/", import.meta.url));
  await mkdir(artifacts, { recursive: true });
  const directory = await mkdtemp(path.join(artifacts, "workspace-volume-root-browser-"));
  const file = path.join(directory, "root-workspace.ts");
  await writeFile(file, "const rootWorkspace = true;\n");
  try {
    await page.goto("/tests/workspace-volume-root.fixture.html");
    const root = path.parse(file).root;
    await page.evaluate(async ({ root, relative }) =>
      (await import("/tests/workspace-volume-root.fixture.ts")).open(root, relative),
      { root, relative: path.relative(root, file) });
    await expect(page.getByRole("tab", { name: "root-workspace.ts", exact: true })).toBeVisible();
    await expect.poll(() => page.evaluate(async () =>
      (await import("/tests/workspace-volume-root.fixture.ts")).documentState()?.loading)).toBe(false);
    await expect(page.locator(".monaco-editor:visible, .file-editor-placeholder:visible")).toBeVisible();
    if (process.env.HARNESS_UX_EVIDENCE) await page.screenshot({
      path: `${process.env.HARNESS_UX_EVIDENCE}/filesystem-root-editor.png`,
    });
    const editor = page.locator(".monaco-editor");
    await expect(editor).toBeVisible();
    await editor.click();
    await page.keyboard.press("ControlOrMeta+End");
    await page.keyboard.insertText("// Saved from the browser\n");
    await page.getByRole("button", { name: /^Save \(/ }).click();
    await expect.poll(() => readFile(file, "utf8")).toContain("// Saved from the browser");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
