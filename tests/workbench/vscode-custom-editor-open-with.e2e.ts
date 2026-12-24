import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { expect, test } from "./fixtures.ts";

test("openWith activates contributed text and readonly custom editors", async ({ page }) => {
  const artifacts = resolve("temp/artifacts");
  await mkdir(artifacts, { recursive: true });
  const root = await mkdtemp(join(artifacts, "vscode-custom-editor-"));
  const workspace = join(root, "workspace");
  const extensions = join(root, "extensions");
  await mkdir(workspace);

  async function install(name: string, contribution: Record<string, unknown>, source: string) {
    const folder = join(extensions, name);
    await mkdir(folder, { recursive: true });
    await writeFile(
      join(folder, "package.json"),
      JSON.stringify({ publisher: "audit", name, version: "1.0.0", main: "index.cjs", ...contribution }),
    );
    await writeFile(join(folder, "index.cjs"), source);
  }

  const resource = join(workspace, "asset.sample");
  const text = join(workspace, "source.txt");
  await writeFile(resource, "Readonly file content");
  await writeFile(text, "Live text document");
  await install("open-launcher", { activationEvents: ["onCommand:audit.custom.open", "onCommand:audit.custom.active"] }, `
const vscode = require("vscode");
exports.activate = ({ subscriptions }) => {
  subscriptions.push(
    vscode.commands.registerCommand("audit.custom.open", (path, viewType, options) =>
      vscode.commands.executeCommand("vscode.openWith", vscode.Uri.file(path), viewType, options),
    ),
    vscode.commands.registerCommand("audit.custom.active", () =>
      vscode.extensions.getExtension("audit.custom-editors")?.isActive ?? false,
    ),
  );
};
`);
  await install("custom-editors", {
    contributes: {
      customEditors: [
        { viewType: "audit.readonly", displayName: "Audit Readonly", selector: [{ filenamePattern: "*.sample" }] },
        { viewType: "audit.text", displayName: "Audit Text", selector: [{ filenamePattern: "*.txt" }] },
      ],
    },
  }, `
const vscode = require("vscode");
const { readFile } = require("node:fs/promises");
exports.activate = ({ subscriptions }) => {
  const state = { opened: 0, rendered: 0, disposed: 0, text: null };
  subscriptions.push(
    vscode.window.registerCustomEditorProvider("audit.readonly", {
      async openCustomDocument(uri) {
        state.opened++;
        const value = await readFile(uri.fsPath, "utf8");
        return { uri, value, dispose() { state.disposed++; } };
      },
      resolveCustomEditor(document, panel) {
        state.rendered++;
        panel.webview.html = '<p id="readonly">' + document.value + '</p>';
      },
    }),
    vscode.window.registerCustomEditorProvider("audit.text", {
      resolveCustomTextEditor(document, panel) {
        state.text = {
          value: document.getText(),
          same: vscode.workspace.textDocuments.includes(document),
        };
        panel.webview.html = '<p id="custom-text">' + document.getText() + '</p>';
      },
    }),
    vscode.commands.registerCommand("audit.custom.state", () => state),
  );
};
`);

  try {
    await page.goto("/");
    await expect(page.getByText("Search commands", { exact: true })).toBeVisible();
    await page.evaluate(async ({ workspace, extensions }) => {
      const fixture = await import("/tests/vscode-virtual-workbench.fixture.ts");
      await fixture.scanAndOpen(workspace, extensions, true);
    }, { workspace, extensions });
    const activeHost = () =>
      page.evaluate(async (workspace) =>
        (await import("/tests/vscode-virtual-workbench.fixture.ts")).activeHost(workspace),
      workspace);
    await expect.poll(activeHost).toBeTruthy();
    const sessionId = (await activeHost())!;
    const execute = (command: string, args: unknown[] = []) =>
      page.evaluate(async ({ sessionId, command, args }) =>
        (await import("/tests/vscode-virtual-workbench.fixture.ts")).execute(sessionId, command, args),
      { sessionId, command, args });
    const open = (path: string, viewType: string, options?: unknown) =>
      execute("audit.custom.open", [path, viewType, options]);

    expect(await execute("audit.custom.active")).toBe(false);
    await open(text, "default");
    await expect(page.getByRole("tab", { name: /source\.txt/ })).toBeVisible();

    await Promise.all([
      open(resource, "audit.readonly", { viewColumn: -2 }),
      open(resource, "audit.readonly"),
    ]);
    const frames = page.frameLocator(".webview-iframe:visible");
    await expect(frames.locator("#readonly")).toHaveText("Readonly file content");
    expect(await execute("audit.custom.active")).toBe(true);
    expect(await execute("audit.custom.state")).toMatchObject({ opened: 1, rendered: 1, disposed: 0 });
    await page.getByRole("button", { name: "Close asset.sample", exact: true }).click();
    await expect.poll(() => execute("audit.custom.state")).toMatchObject({ disposed: 1 });

    await open(text, "audit.text", -2);
    await expect(frames.locator("#custom-text")).toHaveText("Live text document");
    expect(await execute("audit.custom.state")).toMatchObject({
      text: { value: "Live text document", same: true },
    });
    await expect(open(resource, "audit.missing")).rejects.toThrow();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
