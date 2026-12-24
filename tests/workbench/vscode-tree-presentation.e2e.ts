import { expect, test } from "./fixtures.ts";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createBuiltinLanguageHost } from "../helpers/builtin-languages.ts";

const extension = String.raw`
const vscode = require("vscode");
exports.activate = ({ subscriptions }) => {
  let loads = 0;
  const provider = {
    getChildren() { loads++; return ["stable row"]; },
    getTreeItem: value => new vscode.TreeItem(value),
  };
  let view = vscode.window.createTreeView("fixture.presentation", { treeDataProvider: provider });
  subscriptions.push(view);
  subscriptions.push(vscode.window.registerTreeDataProvider("fixture.plain", {
    getChildren: () => [],
    getTreeItem: value => new vscode.TreeItem(value),
  }));
  subscriptions.push(vscode.commands.registerCommand("fixture.showTree", async () => {
    await vscode.commands.executeCommand("fixture.presentation.focus");
    return view.title;
  }));
  subscriptions.push(vscode.commands.registerCommand("fixture.setMetadata", () => {
    view.title = "Matching files";
    view.description = "2 files";
    view.message = "2 results\n<b>literal</b>";
    return { title: view.title, description: view.description, message: view.message };
  }));
  subscriptions.push(vscode.commands.registerCommand("fixture.clearMetadata", () => {
    view.title = undefined;
    view.description = null;
    view.message = "";
  }));
  subscriptions.push(vscode.commands.registerCommand("fixture.loads", () => loads));
  subscriptions.push(vscode.commands.registerCommand("fixture.replaceTree", () => {
    const retired = view;
    retired.dispose();
    view = vscode.window.createTreeView("fixture.presentation", { treeDataProvider: provider });
    subscriptions.push(view);
    view.message = "Replacement message";
    retired.title = "Retired title";
    retired.message = "Retired message";
  }));
};
`;

test("renders localized tree titles and applies dynamic presentation without reloading rows", async ({
  page,
}) => {
  const artifacts = fileURLToPath(new URL("../../temp/artifacts/", import.meta.url));
  await mkdir(artifacts, { recursive: true });
  const root = await mkdtemp(join(artifacts, "vscode-tree-presentation-"));
  const installed = join(root, "extensions");
  const directory = join(installed, "presentation");
  await mkdir(directory, { recursive: true });
  await writeFile(
    join(directory, "package.json"),
    JSON.stringify({
      publisher: "fixture",
      name: "presentation",
      version: "1.0.0",
      main: "./index.cjs",
      activationEvents: ["onCommand:fixture.showTree"],
      contributes: {
        views: {
          explorer: [
            { id: "fixture.presentation", name: "%view.title%" },
            { id: "fixture.plain", name: "Plain provider" },
          ],
        },
      },
    }),
  );
  await writeFile(
    join(directory, "package.nls.json"),
    JSON.stringify({ "view.title": { message: "Contributed name", comment: ["tree title"] } }),
  );
  await writeFile(join(directory, "index.cjs"), extension);
  const session = "tree-presentation";
  const module = "/tests/vscode-tree.fixture.ts";
  const { host, dispose, errors } = await createBuiltinLanguageHost(
    root,
    async (session, method, args) =>
      method.startsWith("tree.")
        ? {
            handled: true,
            result: await page.evaluate(
              ({ module, session, method, args }) =>
                import(module).then((fixture) => fixture.dispatchTreeFixture(session, method, args)),
              { module, session, method, args },
            ),
          }
        : { handled: false },
  );
  try {
    await page.exposeFunction("invokeBuiltinTreeCommand", (name: string, args: unknown[]) =>
      host.executeCommand(session, name, ...args),
    );
    await page.goto("/tests/vscode-empty.fixture.html");
    await page.evaluate(({ module, session }) =>
      import(module).then((fixture) => fixture.openTreeFixture(session)), { module, session });
    await host.scanExtensions(installed);
    await host.startSession(session, [root], { storageRoot: join(root, "storage") });
    const run = (name: string) => host.executeCommand(session, name);
    expect(await run("fixture.showTree")).toBe("Contributed name");
    const tree = page.locator('[data-tree-view="fixture.presentation"]');
    const header = tree.locator(".ext-tree-header");
    const message = tree.locator(".ext-tree-message");
    await expect(header).toHaveText("Contributed name");
    await expect(page.locator('[data-tree-view="fixture.plain"] .ext-tree-header')).toHaveText(
      "Plain provider",
    );
    const row = tree.getByRole("treeitem", { name: /^stable row/ });
    await expect(row).toBeVisible();
    const initialLoads = await run("fixture.loads");
    const rowHandle = await row.elementHandle();
    expect(await run("fixture.setMetadata")).toEqual({
      title: "Matching files",
      description: "2 files",
      message: "2 results\n<b>literal</b>",
    });
    await expect(header).toContainText("Matching files");
    await expect(header).toContainText("2 files");
    await expect(message).toHaveText("2 results\n<b>literal</b>");
    await expect(message.locator("b")).toHaveCount(0);
    expect(await row.evaluate((element, original) => element === original, rowHandle)).toBe(true);
    expect(await run("fixture.loads")).toBe(initialLoads);
    await run("fixture.clearMetadata");
    await expect(header).toHaveText("Contributed name");
    await expect(message).toHaveCount(0);
    await run("fixture.replaceTree");
    await expect(message).toHaveText("Replacement message");
    await expect(header).toHaveText("Contributed name");
  } finally {
    await dispose(session);
    await page.evaluate(async (module) => (await import(module)).closeTreeFixture(), module);
    await rm(root, { recursive: true, force: true });
  }
  expect(errors).toEqual([]);
});
