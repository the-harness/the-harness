import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "./fixtures.ts";
import { captureBrowserErrors } from "../helpers/browser-errors.ts";
import { createBuiltinLanguageHost } from "../helpers/builtin-languages.ts";

test("extension tree reveal locates a hidden item and applies only the requested view options", async ({
  page,
}) => {
  const artifacts = fileURLToPath(new URL("../../temp/artifacts/", import.meta.url));
  mkdirSync(artifacts, { recursive: true });
  const root = mkdtempSync(join(artifacts, "tree-reveal-"));
  const extension = join(root, "extensions/fixture");
  mkdirSync(extension, { recursive: true });
  writeFileSync(
    join(extension, "package.json"),
    JSON.stringify({
      publisher: "regression",
      name: "tree-reveal",
      version: "1.0.0",
      main: "extension.cjs",
      activationEvents: ["onCommand:tree.reveal.ready"],
    }),
  );
  writeFileSync(
    join(extension, "extension.cjs"),
    `
    const vscode = require("vscode");
    exports.activate = context => {
      const items = {
        root: { key: "root", label: "Fixture root" },
        branch: { key: "branch", label: "Fixture branch", parent: "root" },
        other: { key: "other", label: "Duplicate", parent: "branch" },
        target: { key: "target", label: "Duplicate", parent: "branch" },
        first: { key: "first", label: "First level", parent: "other" },
        second: { key: "second", label: "Second level", parent: "first" },
        third: { key: "third", label: "Third level", parent: "second" },
        fourth: { key: "fourth", label: "Fourth level", parent: "third" },
      };
      const padding = Array.from({ length: 24 }, (_, i) => ({ key: String(i), label: "Row " + i }));
      const children = key => Object.values(items).filter(item => item.parent === key);
      let invocations = 0;
      const selections = [];
      const provider = {
        async getParent(item) {
          return item.parent ? { ...items[item.parent] } : undefined;
        },
        getTreeItem(item) {
          const state = children(item.key).length ? vscode.TreeItemCollapsibleState.Collapsed : 0;
          const presentation = new vscode.TreeItem(item.label, state);
          if (item.key === "root" || item.key === "branch") presentation.id = item.key;
          if (item === items.target) presentation.command = { command: "tree.reveal.invoke", title: "Invoke" };
          return presentation;
        },
        getChildren(parent) {
          return parent ? children(parent.key) : [...padding, { ...items.root }];
        },
      };
      const view = vscode.window.createTreeView("fixture.reveal", { treeDataProvider: provider });
      const missing = vscode.window.createTreeView("fixture.missingParent", {
        treeDataProvider: { getTreeItem: provider.getTreeItem, getChildren: () => [items.target] },
      });
      context.subscriptions.push(
        view,
        missing,
        view.onDidChangeSelection(event => selections.push(event.selection.map(item => item.key))),
        vscode.commands.registerCommand("tree.reveal.ready", () => {}),
        vscode.commands.registerCommand("tree.reveal.invoke", () => invocations++),
        vscode.commands.registerCommand("tree.reveal.target", () => view.reveal(items.target)),
        vscode.commands.registerCommand("tree.reveal.other", () =>
          view.reveal(items.other, { select: false, focus: true, expand: 8 })),
        vscode.commands.registerCommand("tree.reveal.missing", async () => {
          try {
            await missing.reveal(items.target);
          } catch (error) {
            return error.message;
          }
        }),
        vscode.commands.registerCommand("tree.reveal.state", () => ({
          selectedOriginal: view.selection[0] === items.target, selections, invocations,
        })),
      );
    };
    `,
  );
  const getBrowserErrors = await captureBrowserErrors(page);
  await page.goto("/");
  await page.addStyleTag({
    content: '.ext-tree-views:has(> [data-tree-view="fixture.reveal"]) { height: 140px; overflow: auto; }',
  });
  const fixture = await createBuiltinLanguageHost(root, async (session, method, args) => {
    if (!method.startsWith("tree.")) return { handled: false };
    return {
      handled: true,
      result: await page.evaluate(
        ({ session, method, args }) =>
          import("/tests/vscode-tree.fixture.ts").then(({ dispatchTreeFixture }) =>
            dispatchTreeFixture(session, method, args),
          ),
        { session, method, args },
      ),
    };
  });
  const execute = (command: string, ...args: unknown[]) =>
    fixture.host.executeCommand("tree-reveal", command, ...args);
  await page.exposeFunction("invokeBuiltinTreeCommand", (command: string, args: unknown[]) =>
    execute(command, ...args),
  );
  await page.evaluate(async () => {
    const focus = document.createElement("button");
    focus.id = "tree-reveal-previous-focus";
    focus.textContent = "Previous focus";
    document.body.appendChild(focus);
    focus.focus();
    (await import("/tests/vscode-tree.fixture.ts")).openTreeFixture("tree-reveal");
  });
  try {
    await fixture.host.scanExtensions(join(root, "extensions"));
    await fixture.host.startSession("tree-reveal", [root], { storageRoot: join(root, "host-storage") });
    await execute("tree.reveal.ready");
    const tree = page.locator('[data-tree-view="fixture.reveal"]');
    await expect(tree).toBeHidden();
    await execute("tree.reveal.target");
    const duplicate = tree.getByRole("treeitem", { name: /^Duplicate/ });
    const selected = duplicate.nth(1);
    await expect(selected).toHaveAttribute("aria-selected", "true");
    await expect(tree.getByRole("treeitem", { name: /^Fixture branch/ })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
    await expect(page.locator("#tree-reveal-previous-focus")).toBeFocused();
    expect(await tree.evaluate((element) => element.parentElement!.scrollTop)).toBeGreaterThan(0);

    const header = tree.locator(".ext-tree-toggle");
    await header.click();
    await expect(tree.getByRole("tree")).toHaveCount(0);
    await execute("tree.reveal.other");
    await expect(header).toHaveAttribute("aria-expanded", "true");
    await expect(tree.getByRole("tree")).toBeFocused();
    await expect(duplicate.nth(0)).toHaveClass(/\bfocused\b/);
    await expect(selected).toHaveAttribute("aria-selected", "true");
    await expect(tree.getByRole("treeitem", { name: /^Third level/ })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
    await expect(tree.getByRole("treeitem", { name: /^Fourth level/ })).toHaveCount(0);
    expect(await execute("tree.reveal.state")).toEqual({
      selectedOriginal: true,
      selections: [["target"]],
      invocations: 0,
    });
    expect(await execute("tree.reveal.missing")).toMatch(/getParent/);
  } finally {
    await fixture.dispose("tree-reveal");
    await page.evaluate(async () =>
      (await import("/tests/vscode-tree.fixture.ts")).closeTreeFixture(),
    );
    rmSync(root, { recursive: true, force: true });
  }
  expect(fixture.errors).toEqual([]);
  expect(await getBrowserErrors()).toEqual([]);
});
