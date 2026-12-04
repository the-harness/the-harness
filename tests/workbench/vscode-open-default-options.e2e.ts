import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "./fixtures.ts";

test("vscode.open and virtual editors treat omitted and null options as defaults", async ({ page }) => {
  const artifacts = join(import.meta.dirname, "../../temp/artifacts");
  await mkdir(artifacts, { recursive: true });
  const root = await mkdtemp(join(artifacts, "vscode-open-defaults-"));
  const extensions = join(root, "extensions");
  const extension = join(extensions, "open-defaults");
  await mkdir(extension, { recursive: true });
  await writeFile(join(extension, "package.json"), JSON.stringify({
    publisher: "audit", name: "open-defaults", version: "1.0.0", main: "index.cjs",
    activationEvents: ["onCommand:audit.openDefault"],
  }));
  await writeFile(join(extension, "index.cjs"), `
const vscode = require("vscode");
exports.activate = ({ subscriptions }) => {
  subscriptions.push(vscode.workspace.registerTextDocumentContentProvider("audit-open", {
    provideTextDocumentContent: uri => "Virtual default " + uri.path,
  }));
  subscriptions.push(vscode.commands.registerCommand("audit.openVirtualDefault", mode => {
    const uri = vscode.Uri.parse("audit-open:/" + mode);
    return mode === "omitted"
      ? vscode.window.showTextDocument(uri)
      : vscode.window.showTextDocument(uri, null);
  }));
  subscriptions.push(vscode.commands.registerCommand("audit.openDefault", (path, mode) =>
    mode === "omitted"
      ? vscode.commands.executeCommand("vscode.open", vscode.Uri.file(path))
      : vscode.commands.executeCommand("vscode.open", vscode.Uri.file(path), null)
  ));
};
`);
  try {
    await page.goto("/");
    await expect(page.getByRole("button", { name: "Open command palette" })).toBeVisible();
    await page.evaluate(async ({ extensions, root }) => {
      await (await import("/tests/vscode-open-default-options.fixture.ts")).prepare(extensions, root);
    }, { extensions, root });
    for (const mode of ["omitted", "null"]) {
      const file = join(root, `${mode}.txt`);
      await writeFile(file, `Opened with ${mode} options`);
      await expect(async () => {
        await page.evaluate(async ({ file, mode }) =>
          (await import("/tests/vscode-open-default-options.fixture.ts")).open(file, mode),
        { file, mode });
        await expect.poll(() => page.evaluate(async () =>
          (await import("/tests/vscode-open-default-options.fixture.ts")).activePath(),
        )).toBe(file);
      }).toPass({ timeout: 15_000 });
      await expect(page.locator(".monaco-editor").filter({ visible: true }).last()).toContainText(`Opened with ${mode} options`);
    }
    for (const mode of ["omitted", "null"]) {
      await page.evaluate(async mode =>
        (await import("/tests/vscode-open-default-options.fixture.ts")).openVirtual(mode), mode);
      await expect.poll(() => page.evaluate(async () =>
        (await import("/tests/vscode-open-default-options.fixture.ts")).activeUri(),
      )).toBe(`audit-open:/${mode}`);
      await expect(page.locator(".monaco-editor").filter({ visible: true }).last()).toContainText(`Virtual default /${mode}`);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
