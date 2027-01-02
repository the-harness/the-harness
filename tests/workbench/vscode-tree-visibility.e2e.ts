import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "./component-fixtures.ts";
import { createBuiltinLanguageHost } from "../helpers/builtin-languages.ts";

test("a contributed tree refreshes when its real workbench view becomes visible", async ({ page }) => {
  const artifacts = fileURLToPath(new URL("../../temp/artifacts/", import.meta.url));
  mkdirSync(artifacts, { recursive: true });
  const root = mkdtempSync(join(artifacts, "tree-visibility-"));
  const extension = join(root, "extensions", "visibility");
  mkdirSync(extension, { recursive: true });
  writeFileSync(join(extension, "package.json"), JSON.stringify({
    publisher: "fixture", name: "tree-visibility", version: "1.0.0", main: "extension.cjs",
    activationEvents: ["onCommand:visibility.snapshot"],
    contributes: { views: { explorer: [{ id: "visibility.tree", name: "Deployment resources" }] } },
  }));
  writeFileSync(join(extension, "extension.cjs"), `
    const vscode = require("vscode");
    exports.activate = context => {
      let current = 1, loaded = 0;
      const events = [];
      const changed = new vscode.EventEmitter();
      const view = vscode.window.createTreeView("visibility.tree", { treeDataProvider: {
        onDidChangeTreeData: changed.event,
        getChildren: () => [new vscode.TreeItem(loaded ? "Resource revision " + loaded : "Waiting to refresh resources")],
        getTreeItem: value => value,
      } });
      const initial = view.visible;
      context.subscriptions.push(view, changed, view.onDidChangeVisibility(event => {
        events.push({ event: event.visible, property: view.visible });
        if (event.visible) { loaded = current; changed.fire(); }
      }), vscode.commands.registerCommand("visibility.snapshot", () => ({ initial, visible: view.visible, events })),
      vscode.commands.registerCommand("visibility.update", () => { current++; }));
    };
  `);
  const module = "/tests/vscode-tree-visibility.fixture.ts";
  const session = "tree-visibility";
  const fixture = await createBuiltinLanguageHost(root, async (session, method, args) => {
    if (!method.startsWith("tree.")) return { handled: false };
    return { handled: true, result: await page.evaluate(
      ({ module, session, method, args }) => import(module).then(fixture => fixture.dispatchTreeFixture(session, method, args)),
      { module, session, method, args },
    ) };
  });
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await page.exposeFunction("invokeBuiltinTreeCommand", (command: string, args: unknown[]) =>
      fixture.host.executeCommand(session, command, ...args));
    await page.goto("/tests/empty.html");
    await page.evaluate(({ module, session }) => import(module).then(fixture => fixture.openVisibilityFixture(session)), { module, session });
    await fixture.host.scanExtensions(join(root, "extensions"));
    await fixture.host.startSession(session, [root], { storageRoot: join(root, "storage") });
    const snapshot = () => fixture.host.executeCommand(session, "visibility.snapshot");
    await snapshot();
    await page.getByRole("button", { name: "Show resources", exact: true }).click();
    await expect(page.locator('[data-tree-view="visibility.tree"]')).toBeVisible();
    await expect(page.locator('[data-tree-view="visibility.tree"] .vc-tree-row')).toHaveCount(1);
    if (process.env.HARNESS_UX_CAPTURE_DIR) {
      mkdirSync(process.env.HARNESS_UX_CAPTURE_DIR, { recursive: true });
      await page.locator("main").screenshot({ path: join(process.env.HARNESS_UX_CAPTURE_DIR, `${process.env.HARNESS_UX_PHASE ?? "after"}-tree-visible.png`), animations: "disabled" });
    }
    await expect(page.getByRole("treeitem", { name: /^Resource revision 1/ })).toBeVisible();
    await expect.poll(snapshot).toMatchObject({ initial: false, visible: true, events: [{ event: true, property: true }] });
    await page.getByRole("button", { name: "Show output", exact: true }).click();
    await expect.poll(snapshot).toMatchObject({ visible: false });
    await fixture.host.executeCommand(session, "visibility.update");
    await page.getByRole("button", { name: "Show resources", exact: true }).click();
    await expect(page.getByRole("treeitem", { name: /^Resource revision 2/ })).toBeVisible();
    await page.getByRole("button", { name: "Hide sidebar", exact: true }).click();
    await expect.poll(snapshot).toMatchObject({ visible: false });
    await page.getByRole("button", { name: "Show resources", exact: true }).click();
    await expect.poll(snapshot).toMatchObject({ visible: true, events: [
      { event: true, property: true }, { event: false, property: false },
      { event: true, property: true }, { event: false, property: false }, { event: true, property: true },
    ] });
    expect(errors).toEqual([]);
    expect(fixture.errors).toEqual([]);
  } finally {
    await page.evaluate(module => import(module).then(fixture => fixture.closeTreeFixture()), module);
    await fixture.dispose(session);
      rmSync(root, { recursive: true, force: true });
}
});
