import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "./fixtures.ts";
import { createBuiltinLanguageHost } from "../helpers/builtin-languages.ts";

test("extension tree items retain icons, tooltips, highlights, descriptions and accessible labels", async ({ page }) => {
  test.setTimeout(60_000);
  const artifacts = fileURLToPath(new URL("../../temp/artifacts/", import.meta.url));
  await mkdir(artifacts, { recursive: true });
  const root = await mkdtemp(join(artifacts, "tree-details-"));
  const installed = join(root, "extensions");
  const extension = join(installed, "details");
  await mkdir(extension, { recursive: true });
  await writeFile(join(extension, "package.json"), JSON.stringify({
    publisher: "fixture", name: "tree-details", version: "1.0.0", main: "index.cjs",
    activationEvents: ["onCommand:details.open"],
    contributes: { views: { explorer: [{ id: "details.tree", name: "Deployment resources" }] } },
  }));
  await writeFile(join(extension, "light.svg"), '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><circle cx="8" cy="8" r="6" fill="#0067b1"/></svg>');
  await writeFile(join(extension, "dark.svg"), '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><circle cx="8" cy="8" r="6" fill="#4fc1ff"/></svg>');
  await writeFile(join(extension, "index.cjs"), String.raw`
    const vscode = require("vscode");
    const path = require("node:path");
    exports.activate = context => {
      const ready = new vscode.TreeItem({ label: "Deployment ready", highlights: [[0, 10]] });
      ready.iconPath = new vscode.ThemeIcon("check", new vscode.ThemeColor("charts.green"));
      ready.tooltip = "Latest successful deployment: production";
      const file = new vscode.TreeItem(vscode.Uri.file(path.join(vscode.workspace.workspaceFolders[0].uri.fsPath, "src/features/view.ts")));
      file.description = true;
      file.iconPath = vscode.ThemeIcon.File;
      const log = new vscode.TreeItem("deployment.log");
      log.accessibilityInformation = { label: "Open deployment log" };
      const target = new vscode.TreeItem("Deployment target");
      target.iconPath = { light: vscode.Uri.file(path.join(__dirname, "light.svg")), dark: path.join(__dirname, "dark.svg") };
      const checked = new vscode.TreeItem("Include preview environment");
      checked.checkboxState = { state: 0, tooltip: "Also deploy the preview environment", accessibilityInformation: { label: "Include preview environment checkbox" } };
      const view = vscode.window.createTreeView("details.tree", { treeDataProvider: {
        getChildren: () => [ready, file, log, target, checked], getTreeItem: item => item,
      } });
      context.subscriptions.push(view, vscode.commands.registerCommand("details.open", () => vscode.commands.executeCommand("details.tree.focus")));
    };
  `);
  const module = "/tests/vscode-tree-details.fixture.ts";
  const session = "tree-details";
  const fixture = await createBuiltinLanguageHost(root, async (session, method, args) => {
    if (!method.startsWith("tree.")) return { handled: false };
    return { handled: true, result: await page.evaluate(
      ({ module, session, method, args }) => import(module).then(fixture => fixture.dispatchTreeFixture(session, method, args)),
      { module, session, method, args },
    ) };
  });
  try {
    await page.exposeFunction("invokeBuiltinTreeCommand", (name: string, args: unknown[]) => fixture.host.executeCommand(session, name, ...args));
    await page.goto("/tests/vscode-empty.fixture.html");
    await page.evaluate(({ module, session }) => import(module).then(fixture => fixture.openDetailsFixture(session)), { module, session });
    await fixture.host.scanExtensions(installed);
    await fixture.host.startSession(session, [root], { storageRoot: join(root, "storage") });
    await fixture.host.executeCommand(session, "details.open");
    const tree = page.locator('[data-tree-view="details.tree"]');
    const ready = tree.getByRole("treeitem", { name: /^Deployment ready/ });
    await expect(ready).toBeVisible();
    if (process.env.HARNESS_UX_CAPTURE_DIR) {
      await mkdir(process.env.HARNESS_UX_CAPTURE_DIR, { recursive: true });
      await page.screenshot({ path: join(process.env.HARNESS_UX_CAPTURE_DIR, `${process.env.HARNESS_UX_PHASE ?? "after"}-tree-details.png`), animations: "disabled" });
    }
    await expect.soft(ready.locator(".ext-tree-icon")).toBeVisible();
    await expect.soft(ready.locator(".ext-tree-icon")).toHaveCSS("mask-image", /url\(/);
    await expect.soft(ready.locator(".ext-tree-icon")).toHaveCSS("color", "rgb(137, 209, 133)");
    await expect.soft(ready.locator(".vc-tree-label-container")).toHaveAttribute("title", "Latest successful deployment: production");
    await expect.soft(ready.locator(".ext-tree-highlight")).toHaveText("Deployment");
    await expect.soft(tree.locator(".vc-tree-description")).toHaveText("src/features");
    await expect.soft(tree.getByRole("treeitem", { name: "Open deployment log", exact: true })).toBeVisible();
    await expect.soft(tree.getByRole("checkbox")).toHaveAttribute("title", "Also deploy the preview environment");
    const target = tree.getByRole("treeitem", { name: /^Deployment target/ });
    const darkIcon = target.locator(".ext-tree-icon-dark");
    await expect.soft(darkIcon).toBeVisible();
    await expect.soft(darkIcon).toHaveJSProperty("naturalWidth", 16);
    await page.evaluate(() => { document.documentElement.dataset.theme = "light"; });
    await expect.soft(target.locator(".ext-tree-icon-light")).toBeVisible();
    await expect.soft(darkIcon).toBeHidden();
  } finally {
    await fixture.dispose(session);
    await page.evaluate(async module => (await import(module)).closeTreeFixture(), module);
    await rm(root, { recursive: true, force: true });
  }
  expect(fixture.errors).toEqual([]);
});
