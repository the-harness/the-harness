import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "./component-fixtures.ts";
import { createBuiltinLanguageHost } from "../helpers/builtin-languages.ts";

test("extension decorations follow provider invalidation, tab resource identity and workspace ownership", async ({ page }) => {
  test.setTimeout(120_000);
  const artifacts = join(import.meta.dirname, "../../temp/artifacts");
  mkdirSync(artifacts, { recursive: true });
  const root = mkdtempSync(join(artifacts, "file-decoration-display-"));
  const workspace = join(root, "workspace");
  const extensions = join(root, "extensions");
  const extension = join(extensions, "decorations");
  mkdirSync(join(workspace, "nested"), { recursive: true });
  mkdirSync(extension, { recursive: true });
  writeFileSync(join(workspace, "sample.txt"), "sample\n");
  writeFileSync(join(workspace, "nested", "child.txt"), "child\n");
  writeFileSync(join(extension, "package.json"), JSON.stringify({
    publisher: "fixture", name: "decoration-display", version: "1.0.0", main: "./index.cjs",
    activationEvents: ["onCommand:fixture.decorationReady"],
  }));
  writeFileSync(join(extension, "index.cjs"), String.raw`
const v = require("vscode");
exports.activate = ({ subscriptions }) => {
  const changes = new v.EventEmitter();
  let badge = "X";
  const seen = [];
  let delayed = false, finish;
  const register = () => v.window.registerFileDecorationProvider({
    onDidChangeFileDecorations: changes.event,
    provideFileDecoration(uri) {
      seen.push(uri.toString());
      if (delayed && uri.path.endsWith("sample.txt")) {
        delayed = false;
        return new Promise(resolve => { finish = () => resolve(new v.FileDecoration("OLD", "Stale result")); });
      }
      if (uri.path.endsWith("sample.txt") || uri.scheme === "deco")
        return new v.FileDecoration(badge, "Fixture " + badge, new v.ThemeColor("list.warningForeground"));
      if (uri.path.endsWith("child.txt")) {
        const value = new v.FileDecoration("C", "Child decoration");
        value.propagate = true;
        return value;
      }
    },
  });
  let provider = register();
  subscriptions.push(provider);
  subscriptions.push(v.workspace.registerTextDocumentContentProvider("deco", { provideTextDocumentContent: () => "virtual" }));
  subscriptions.push(v.commands.registerCommand("fixture.decorationReady", () => true));
  subscriptions.push(v.commands.registerCommand("fixture.decorationRefresh", () => { badge = "Y"; changes.fire(); }));
  subscriptions.push(v.commands.registerCommand("fixture.decorationRemove", () => provider.dispose()));
  subscriptions.push(v.commands.registerCommand("fixture.decorationRegister", () => { provider = register(); subscriptions.push(provider); }));
  subscriptions.push(v.commands.registerCommand("fixture.decorationDelay", () => { delayed = true; changes.fire(); }));
  subscriptions.push(v.commands.registerCommand("fixture.decorationFinish", () => { finish?.(); }));
  subscriptions.push(v.commands.registerCommand("fixture.decorationSeen", () => seen));
  subscriptions.push(v.commands.registerCommand("fixture.decorationChild", () => {
    changes.fire(v.Uri.joinPath(v.workspace.workspaceFolders[0].uri, "nested", "child.txt"));
  }));
};
`);
  // The UI dependency graph loads the storage token; this fixture never instantiates its backend.
  await page.route("**/@id/__vite-browser-external:node:sqlite", route => route.fulfill({
    contentType: "application/javascript",
    body: "export default { DatabaseSync: class { constructor() { throw new Error(\"SQLite is outside this UI fixture\"); } } };",
  }));
  await page.goto("/tests/empty.html");
  const fixture = await createBuiltinLanguageHost(root, async (session, method, args) => {
    if (!method.includes("FileDecoration") && method !== "window.changeFileDecorations") return { handled: false };
    const handled = await page.evaluate(async ({ session, method, args }) =>
      (await import("/tests/vscode-file-decoration-display.fixture.ts")).dispatch(session, method, args), { session, method, args });
    return { handled };
  });
  try {
    await page.exposeFunction("invokeDecoration", (command: string, args: unknown[]) => fixture.host.executeCommand("decorations", command, ...args));
    await page.evaluate(async (root) => (await import("/tests/vscode-file-decoration-display.fixture.ts")).mount(root), workspace);
    await fixture.host.scanExtensions(extensions);
    await fixture.host.startSession("decorations", [workspace], { storageRoot: join(root, "storage") });
    const command = (name: string) => fixture.host.executeCommand("decorations", name);
    await command("fixture.decorationReady");
    const tab = page.locator(".workbench-tab").filter({ has: page.locator(".workbench-tab-title", { hasText: "sample.txt" }) });
    await expect(tab.locator(".workbench-tab-badge")).toHaveText("X");
    await expect(tab).toHaveAttribute("title", /Fixture X/);
    const sample = page.getByRole("tree", { name: "Explorer", exact: true }).locator('[role="treeitem"]').filter({ hasText: "sample.txt" });
    await expect(sample.locator("[data-decoration]")).toHaveAttribute("data-decoration", "X");
    await command("fixture.decorationChild");
    const nested = page.getByRole("tree", { name: "Explorer", exact: true }).locator('[role="treeitem"]').filter({ hasText: /^nested/ });
    await expect(nested.locator("[data-decoration]")).toHaveAttribute("data-decoration", "•");
    const virtual = page.locator(".workbench-tab").filter({ hasText: "virtual.txt" });
    await expect(virtual.locator(".workbench-tab-badge")).toHaveText("X");
    expect(await command("fixture.decorationSeen")).toContain("deco:/virtual.txt?revision%3D7#selection");
    await page.evaluate(async () => (await import("/tests/vscode-file-decoration-display.fixture.ts")).dirty());
    await expect(tab.locator(".workbench-tab-title")).toHaveText("● sample.txt");
    await command("fixture.decorationRefresh");
    await expect(tab.locator(".workbench-tab-badge")).toHaveText("Y");
    await expect(virtual.locator(".workbench-tab-badge")).toHaveText("Y");
    await page.evaluate(async () => {
      const fixture = await import("/tests/vscode-file-decoration-display.fixture.ts");
      fixture.configure("explorer.decorations.badges", false);
      fixture.configure("workbench.editor.decorations.colors", false);
    });
    await expect(sample.locator("[data-decoration]")).toHaveAttribute("data-decoration", "●");
    await expect(tab.locator(".workbench-tab-badge")).toHaveText("Y");
    await expect(tab.locator(".workbench-tab-title")).not.toHaveAttribute("style", /--vscode-/);
    await command("fixture.decorationDelay");
    await expect(tab.locator(".workbench-tab-badge")).toHaveCount(0);
    await command("fixture.decorationRemove");
    await command("fixture.decorationFinish");
    await expect(tab.locator(".workbench-tab-badge")).toHaveCount(0);
    await command("fixture.decorationRegister");
    await expect(tab.locator(".workbench-tab-badge")).toHaveText("Y");
    await page.evaluate(async () => (await import("/tests/vscode-file-decoration-display.fixture.ts")).switchWorkspace());
    await expect(tab.locator(".workbench-tab-badge")).toHaveCount(0);
    await expect(virtual.locator(".workbench-tab-badge")).toHaveCount(0);
    await command("fixture.decorationRemove");
    await expect(tab.locator(".workbench-tab-badge")).toHaveCount(0);
    await expect(virtual.locator(".workbench-tab-badge")).toHaveCount(0);
    await expect(sample.locator("[data-decoration]")).not.toHaveAttribute("data-decoration", "Y");
  } finally {
    await fixture.dispose("decorations");
      rmSync(root, { recursive: true, force: true });
}
});
