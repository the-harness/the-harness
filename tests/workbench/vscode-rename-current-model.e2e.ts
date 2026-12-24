import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "./fixtures.ts";

test("F2 applies same-document edits and rejects an invalid mixed-file batch without partial changes", async ({ page }) => {
  const artifacts = join(import.meta.dirname, "../../temp/artifacts");
  await mkdir(artifacts, { recursive: true });
  const root = await mkdtemp(join(artifacts, "vscode-rename-model-"));
  const extensions = join(root, "extensions");
  const extension = join(extensions, "rename-model");
  await mkdir(extension, { recursive: true });
  await writeFile(join(extension, "package.json"), JSON.stringify({
    publisher: "audit", name: "rename-model", version: "1.0.0", main: "index.cjs",
    activationEvents: ["onLanguage:plaintext"],
  }));
  await writeFile(join(extension, "index.cjs"), `
const vscode = require("vscode");
exports.activate = ({ subscriptions }) => {
  subscriptions.push(vscode.languages.registerRenameProvider("plaintext", {
    prepareRename: () => ({ range: new vscode.Range(0, 0, 0, 6), placeholder: "symbol" }),
    provideRenameEdits(document, position, newName) {
      const edits = new vscode.WorkspaceEdit();
      edits.replace(document.uri, new vscode.Range(0, 0, 0, 6), newName);
      if (document.fileName.endsWith("workspace.txt")) {
        const target = vscode.Uri.file(require("node:path").join(require("node:path").dirname(document.fileName), "closed.txt"));
        edits.replace(target, new vscode.Range(0, 0, 0, 6), newName);
      }
      if (document.fileName.endsWith("mixed.txt")) {
        const target = vscode.Uri.file(require("node:path").join(require("node:path").dirname(document.fileName), "closed.txt"));
        edits.replace(target, new vscode.Range(99, 0, 99, 6), newName);
      }
      return edits;
    },
  }));
};
`);
  const single = join(root, "single.txt");
  const mixed = join(root, "mixed.txt");
  const closed = join(root, "closed.txt");
  const workspace = join(root, "workspace.txt");
  await writeFile(workspace, "symbol workspace");
  await writeFile(single, "symbol local");
  await writeFile(mixed, "symbol mixed");
  await writeFile(closed, "symbol closed");
  const open = (file: string) => page.evaluate(async file =>
    (await import("/tests/vscode-builtin-languages.fixture.ts")).openDocument(file), file);
  const text = () => page.evaluate(async () => (await import("/tests/vscode-builtin-languages.fixture.ts")).editorState().text);
  const copies = () => page.evaluate(async () => (await import("/tests/workspace-rename.fixture.ts")).workingCopies());
  const rename = async () => {
    await page.locator(".monaco-editor").filter({ visible: true }).first().click({ position: { x: 90, y: 10 } });
    await page.keyboard.press(process.platform === "darwin" ? "Meta+Home" : "Control+Home");
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("F2");
    const input = page.locator(".rename-input").filter({ visible: true });
    await expect(input).toBeVisible();
    await input.press(process.platform === "darwin" ? "Meta+A" : "Control+A");
    await page.keyboard.type("renamed");
    await page.keyboard.press("Enter");
    await expect(input).toBeHidden();
  };
  try {
    await page.goto("/");
    await expect(page.getByRole("button", { name: "Open command palette" })).toBeVisible();
    await page.evaluate(async ({ extensions, root }) =>
      (await import("/tests/vscode-open-default-options.fixture.ts")).prepare(extensions, root),
    { extensions, root });
    await expect(() => open(single)).toPass({ timeout: 20_000 });
    await expect(rename).toPass({ timeout: 10_000 });
    await expect.poll(() => page.evaluate(async () => (await import("/tests/vscode-builtin-languages.fixture.ts")).editorState().text)).toBe("renamed local");
    await page.keyboard.press(process.platform === "darwin" ? "Meta+S" : "Control+S");
    await expect.poll(() => readFile(single, "utf8")).toBe("renamed local");
    await open(workspace);
    await page.locator(".monaco-editor").filter({ visible: true }).first().click({ position: { x: 90, y: 10 } });
    await page.evaluate(async () => (await import("/tests/vscode-builtin-languages.fixture.ts")).position(1, 3));
    await page.keyboard.press("F2");
    await expect(page.locator(".rename-input").filter({ visible: true })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect.poll(text).toBe("symbol workspace");
    await page.evaluate(async () => (await import("/tests/vscode-builtin-languages.fixture.ts")).position(1, 17));
    await page.keyboard.type(" dirty");
    await rename();
    await expect.poll(text).toBe("renamed workspace dirty");
    expect(await readFile(workspace, "utf8")).toBe("symbol workspace");
    expect(await readFile(closed, "utf8")).toBe("symbol closed");
    await page.keyboard.press(process.platform === "darwin" ? "Meta+Z" : "Control+Z");
    await expect.poll(text).toBe("symbol workspace dirty");
    await expect.poll(copies).toEqual(expect.arrayContaining([expect.objectContaining({ path: closed, text: "symbol closed" })]));
    await page.keyboard.press(process.platform === "darwin" ? "Meta+Shift+Z" : "Control+Y");
    await expect.poll(text).toBe("renamed workspace dirty");
    await expect.poll(copies).toEqual(expect.arrayContaining([expect.objectContaining({ path: closed, text: "renamed closed" })]));
    await page.evaluate(async () => (await import("/tests/workspace-rename.fixture.ts")).saveAll());
    await expect.poll(() => readFile(workspace, "utf8")).toBe("renamed workspace dirty");
    await expect.poll(() => readFile(closed, "utf8")).toBe("renamed closed");
    await open(mixed);
    const rejection = page.waitForEvent("console", message => message.text().includes("Rename failed to apply edits"));
    await rename();
    await rejection;
    await expect.poll(text).toBe("symbol mixed");
    expect(await readFile(mixed, "utf8")).toBe("symbol mixed");
    expect(await readFile(closed, "utf8")).toBe("renamed closed");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
