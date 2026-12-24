import { captureBrowserErrors } from "../helpers/browser-errors.ts";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "./fixtures.ts";
import { createBuiltinLanguageHost } from "../helpers/builtin-languages.ts";

test("tree focus, selection, checkbox and commands preserve extension element identity through the real UI", async ({
  page,
}) => {
  const artifacts = fileURLToPath(new URL("../../temp/artifacts/", import.meta.url));
  mkdirSync(artifacts, { recursive: true });
  const root = mkdtempSync(join(artifacts, "tree-events-"));
  const extension = join(root, "extensions/fixture");
  mkdirSync(extension, { recursive: true });
  writeFileSync(
    join(extension, "package.json"),
    JSON.stringify({
      publisher: "regression",
      name: "tree-events",
      version: "1.0.0",
      main: "extension.cjs",
      activationEvents: ["onCommand:tree.ready"],
    }),
  );
  writeFileSync(
    join(extension, "extension.cjs"),
    `
    const vscode = require('vscode');
    exports.activate = context => {
      let changed, invoked, invocations = 0;
      let invokedWithSelection;
      const selections = [];
      const expansions = [];
      const issuedRoots = new WeakSet();
      const label = entry => entry?.label;
      let revision = 0, delayNext = false, finishDelayed, removed = false;
      const refresh = new vscode.EventEmitter();
      class Item extends vscode.TreeItem {
        #value;
        constructor() {
          super(revision ? 'Updated item' : 'Fixture item');
          this.id = 'item';
          this.#value = 43 + revision;
          this.checkboxState = vscode.TreeItemCheckboxState.Unchecked;
          this.command = { command: 'tree.invoke', title: 'Invoke', arguments: [this] };
        }
        value() { return this.#value; }
      }
      const treeDataProvider = {
        onDidChangeTreeData: refresh.event,
        getChildren(parent) {
          if (removed) return [];
          if (parent?.id === 'nested') return [new Item()];
          if (parent?.id === 'root') {
            const group = new vscode.TreeItem('Nested folder', vscode.TreeItemCollapsibleState.Expanded);
            group.id = 'nested';
            return [group];
          }
          const root = new vscode.TreeItem(revision ? 'Renamed branch' : 'Fixture branch', vscode.TreeItemCollapsibleState.Collapsed);
          root.id = 'root';
          issuedRoots.add(root);
          if (delayNext) {
            delayNext = false;
            return new Promise(resolve => { finishDelayed = () => resolve([root]); });
          }
          return [root];
        },
        getTreeItem: item => item,
      };
      const view = vscode.window.createTreeView('fixture.tree', { treeDataProvider });
      const visibility = [view.visible];
      const multi = vscode.window.createTreeView('fixture.multi', {
        canSelectMany: true,
        treeDataProvider: {
          getChildren: () => ['First', 'Second', 'Third', 'Fourth'],
          getTreeItem: name => new vscode.TreeItem(name),
        },
      });
      function makeCheckboxTree(viewId, manageCheckboxStateManually) {
        const item = (label, collapsibleState) => {
          const node = new vscode.TreeItem(label, collapsibleState);
          node.id = label;
          node.checkboxState = vscode.TreeItemCheckboxState.Unchecked;
          return node;
        };
        const parent = item('Parent', vscode.TreeItemCollapsibleState.Collapsed);
        const first = item('First child', vscode.TreeItemCollapsibleState.Collapsed);
        const second = item('Second child');
        const leaf = item('Grandchild');
        first.checkboxState = {
          state: vscode.TreeItemCheckboxState.Unchecked,
          accessibilityInformation: { label: 'First child checkbox' },
        };
        const changed = new vscode.EventEmitter();
        const events = [];
        let childLoads = 0;
        const view = vscode.window.createTreeView(viewId, {
          manageCheckboxStateManually,
          treeDataProvider: {
            onDidChangeTreeData: changed.event,
            getTreeItem: entry => entry,
            getChildren(entry) {
              if (entry === undefined) return [parent];
              childLoads++;
              if (entry === parent) return [first, second];
              return entry === first ? [leaf] : [];
            },
          },
        });
        context.subscriptions.push(changed, view, view.onDidChangeCheckboxState(event => {
          events.push(event.items.map(([entry, state]) => [entry.label, state]));
        }));
        return { changed, snapshot: () => ({ events, childLoads }) };
      }
      const automatic = makeCheckboxTree('fixture.automatic');
      const manual = makeCheckboxTree('fixture.manual', true);
      context.subscriptions.push(vscode.commands.registerCommand('tree.checkboxResult', () => ({
        automatic: automatic.snapshot(),
        manual: manual.snapshot(),
      })));
      context.subscriptions.push(vscode.commands.registerCommand('tree.checkboxRefresh', () => {
        automatic.changed.fire();
      }));
      context.subscriptions.push(refresh, view, view.onDidChangeCheckboxState(event => { changed = event.items.map(([entry,state]) => [entry.value(),state]); }));
      context.subscriptions.push(multi, view.onDidChangeSelection(event => {
        selections.push(event.selection.map(label));
      }));
      context.subscriptions.push(view.onDidChangeVisibility(event => {
        visibility.push(event.visible, view.visible);
      }));
      context.subscriptions.push(vscode.commands.registerCommand('tree.invoke', entry => {
        invoked = entry.value();
        invokedWithSelection = view.selection[0] === entry;
        invocations++;
      }));
      const recordExpansion = (state, { element }) => {
        expansions.push([state, element.id, issuedRoots.has(element)]);
      };
      context.subscriptions.push(
        view.onDidExpandElement(event => recordExpansion('expand', event)),
        view.onDidCollapseElement(event => recordExpansion('collapse', event)),
      );
      context.subscriptions.push(vscode.commands.registerCommand('tree.ready', () => vscode.commands.executeCommand('fixture.tree.focus')));
      context.subscriptions.push(vscode.commands.registerCommand('tree.result', () => ({
        expansions,
        changed, invoked, invocations, invokedWithSelection, waiting: !!finishDelayed,
        selection: view.selection.map(label), selections, multiple: [...multi.selection], visibility,
      })));
      context.subscriptions.push(vscode.commands.registerCommand('tree.delay', () => { delayNext = true; refresh.fire(); }));
      context.subscriptions.push(vscode.commands.registerCommand('tree.refresh', () => { revision++; refresh.fire(); }));
      context.subscriptions.push(vscode.commands.registerCommand('tree.finish', () => { finishDelayed(); finishDelayed = undefined; }));
      context.subscriptions.push(vscode.commands.registerCommand('tree.remove', () => { removed = true; refresh.fire(); }));
    };
  `,
  );
  const getBrowserErrors = await captureBrowserErrors(page);
  await page.goto("/tests/vscode-empty.fixture.html");
  const fixture = await createBuiltinLanguageHost(root, async (session, method, args) => {
    if (!method.startsWith("tree.")) return { handled: false };
    return {
      handled: true,
      result: await page.evaluate(
        async ({ session, method, args }) =>
          (await import("/tests/vscode-tree.fixture.ts")).dispatchTreeFixture(
            session,
            method,
            args,
          ),
        { session, method, args },
      ),
    };
  });
  await page.exposeFunction("invokeBuiltinTreeCommand", (command: string, args: unknown[]) =>
    fixture.host.executeCommand("tree", command, ...args),
  );
  await page.evaluate(async () =>
    (await import("/tests/vscode-tree.fixture.ts")).openTreeFixture("tree"),
  );
  try {
    await fixture.host.scanExtensions(join(root, "extensions"));
    await fixture.host.startSession("tree", [root], { storageRoot: join(root, "host-storage") });
    await fixture.host.executeCommand("tree", "tree.ready");
    await expect(page.getByRole("tree", { name: "fixture.tree", exact: true })).toBeFocused();
    await expect.poll(() => fixture.host.executeCommand("tree", "tree.result")).toMatchObject({
      visibility: [false, true, true],
    });
    const setVisibility = (visible: boolean) =>
      page.evaluate(async (value) => {
        (await import("/tests/vscode-tree.fixture.ts")).setTreeFixtureVisibility(value);
      }, visible);
    await setVisibility(false);
    await expect.poll(() => fixture.host.executeCommand("tree", "tree.result")).toMatchObject({
      visibility: [false, true, true, false, false],
    });
    await setVisibility(true);
    await expect.poll(() => fixture.host.executeCommand("tree", "tree.result")).toMatchObject({
      visibility: [false, true, true, false, false, true, true],
    });
    const branch = page.getByRole("treeitem", { name: /^Fixture branch/ });
    await expect(branch).toHaveAttribute("aria-expanded", "false");
    const originalBranch = await branch.elementHandle();
    await branch.click();
    await expect(page.getByRole("treeitem", { name: /^Nested folder/ })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
    const panel = page.locator(".ext-tree-views");
    const treeBounds = await panel.boundingBox();
    const branchBounds = await branch.boundingBox();
    const branchLabelBounds = await branch.locator(".vc-tree-label").boundingBox();
    const nestedLabelBounds = await page.getByRole("treeitem", { name: /^Nested folder/ }).locator(".vc-tree-label").boundingBox();
    expect(branchBounds!.x - treeBounds!.x).toBe(0);
    expect(branchBounds!.width).toBe(treeBounds!.width);
    expect(nestedLabelBounds!.x - branchLabelBounds!.x).toBe(8);
    const expansionState = () => fixture.host.executeCommand("tree", "tree.result");
    await expect.poll(expansionState).toMatchObject({ expansions: [["expand", "root", true]] });
    const twistie = branch.locator(".vc-tree-twistie");
    await twistie.click();
    await expect(branch).toHaveAttribute("aria-expanded", "false");
    await expect.poll(expansionState).toMatchObject({
      expansions: [["expand", "root", true], ["collapse", "root", true]],
    });
    await twistie.click();
    await expect(branch).toHaveAttribute("aria-expanded", "true");
    const expansions = [["expand", "root", true], ["collapse", "root", true], ["expand", "root", true]];
    await expect.poll(expansionState).toMatchObject({ expansions });
    await page.getByRole("checkbox", { name: "Fixture item" }).check();
    await expect
      .poll(() => fixture.host.executeCommand("tree", "tree.result"))
      .toMatchObject({ changed: [[43, 1]] });
    await page.getByRole("treeitem", { name: /^Fixture item/ }).click();
    await expect
      .poll(() => fixture.host.executeCommand("tree", "tree.result"))
      .toMatchObject({
        invoked: 43,
        invokedWithSelection: true,
        selection: ["Fixture item"],
        selections: [["Fixture branch"], ["Fixture item"]],
      });
    await expect(page.getByRole("treeitem").filter({ hasText: "Fixture item" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await page.getByRole("treeitem", { name: /^Fixture item/ }).click();
    await expect
      .poll(() => fixture.host.executeCommand("tree", "tree.result"))
      .toMatchObject({
        invocations: 2,
        selections: [["Fixture branch"], ["Fixture item"]],
      });

    const multi = page.locator('[data-tree-view="fixture.multi"]');
    await multi.getByRole("treeitem", { name: /^First/ }).click();
    await multi.getByRole("treeitem", { name: /^Third/ }).click({ modifiers: ["Shift"] });
    await expect
      .poll(() => fixture.host.executeCommand("tree", "tree.result"))
      .toMatchObject({ multiple: ["First", "Second", "Third"] });
    await multi.getByRole("treeitem", { name: /^Second/ }).click({ modifiers: ["ControlOrMeta"] });
    await expect
      .poll(() => fixture.host.executeCommand("tree", "tree.result"))
      .toMatchObject({ multiple: ["First", "Third"], selection: ["Fixture item"] });
    const automatic = page.locator('[data-tree-view="fixture.automatic"]');
    const autoParent = automatic.getByRole("checkbox", { name: "Parent" });
    const autoFirst = automatic.getByRole("checkbox", { name: "First child checkbox" });
    const autoSecond = automatic.getByRole("checkbox", { name: "Second child" });
    const grandchild = automatic.getByRole("checkbox", { name: "Grandchild" });
    const checkboxResult = () =>
      fixture.host.executeCommand("tree", "tree.checkboxResult");
    await autoParent.check();
    await expect.poll(checkboxResult).toMatchObject({
      automatic: { childLoads: 0, events: [[["Parent", 1]]] },
    });
    const parent = automatic.getByRole("treeitem", { name: "Parent", exact: true });
    await parent.locator(".vc-tree-label").click();
    await expect(parent).toHaveAttribute("aria-expanded", "false");
    await expect(autoParent).toBeChecked();
    await parent.locator(".vc-tree-twistie").click();
    await expect(autoFirst).toBeChecked();
    await expect(autoSecond).toBeChecked();
    await automatic.getByRole("treeitem", { name: /^First child/ }).locator(".vc-tree-twistie").click();
    await expect(grandchild).toBeChecked();
    await expect.poll(checkboxResult).toMatchObject({
      automatic: {
        childLoads: 2,
        events: [[["Parent", 1]], [["First child", 1], ["Second child", 1]], [["Grandchild", 1]]],
      },
    });

    await grandchild.uncheck();
    await expect(autoFirst).not.toBeChecked();
    await expect(autoParent).not.toBeChecked();
    await expect(autoSecond).toBeChecked();
    await expect.poll(checkboxResult).toMatchObject({
      automatic: {
        events: expect.arrayContaining([[["Grandchild", 0], ["First child", 0], ["Parent", 0]]]),
      },
    });
    await fixture.host.executeCommand("tree", "tree.checkboxRefresh");
    await expect.poll(checkboxResult).toMatchObject({ automatic: { childLoads: 4 } });
    await expect(grandchild).not.toBeChecked();
    await expect(autoSecond).toBeChecked();

    await grandchild.check();
    await expect(autoParent).toBeChecked();
    await autoParent.uncheck();
    await expect(autoFirst).not.toBeChecked();
    await expect(autoSecond).not.toBeChecked();
    await expect(grandchild).not.toBeChecked();

    const manual = page.locator('[data-tree-view="fixture.manual"]');
    const manualParent = manual.getByRole("checkbox", { name: "Parent" });
    const manualFirst = manual.getByRole("checkbox", { name: "First child checkbox" });
    await manualParent.check();
    await manual.getByRole("treeitem", { name: /^Parent/ }).locator(".vc-tree-twistie").click();
    await expect(manualFirst).not.toBeChecked();
    await manualFirst.check();
    await manualParent.uncheck();
    await expect(manualFirst).toBeChecked();
    await expect.poll(checkboxResult).toMatchObject({
      manual: { childLoads: 1, events: [[["Parent", 1]], [["First child", 1]], [["Parent", 0]]] },
    });

    await fixture.host.executeCommand("tree", "tree.delay");
    await expect
      .poll(() => fixture.host.executeCommand("tree", "tree.result"))
      .toMatchObject({
        waiting: true,
      });
    await fixture.host.executeCommand("tree", "tree.refresh");
    const renamedBranch = page.getByRole("treeitem", { name: /^Renamed branch/ });
    await expect(renamedBranch).toHaveAttribute("aria-expanded", "true");
    expect(
      await renamedBranch.evaluate((element, original) => element === original, originalBranch),
    ).toBe(true);
    await fixture.host.executeCommand("tree", "tree.finish");
    await expect
      .poll(() => fixture.host.executeCommand("tree", "tree.result"))
      .toMatchObject({
        selection: ["Updated item"],
        selections: [["Fixture branch"], ["Fixture item"]],
      });
    const updated = page.getByRole("treeitem", { name: /^Updated item/ });
    const fixtureTree = page.getByRole("tree", { name: "fixture.tree", exact: true });
    await fixtureTree.focus();
    await fixtureTree.press("Shift+F10");
    const menu = page.getByRole("menu", { name: "Tree item actions", exact: true });
    await expect(menu.getByRole("menuitem", { name: "Open", exact: true })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(fixtureTree).toBeFocused();
    await expect(updated).toHaveClass(/\bfocused\b/);
    await updated.click({ button: "right" });
    await menu.getByRole("menuitem", { name: "Open", exact: true }).click();
    await expect
      .poll(() => fixture.host.executeCommand("tree", "tree.result"))
      .toMatchObject({
        invoked: 44,
        expansions,
      });
    await expect(branch).toHaveCount(0);
    const getChildren = (...args: string[]) =>
      fixture.host.executeCommand<{ id: string }[]>(
        "tree",
        "__tree.getChildren.fixture.tree",
        ...args,
      );
    const [rootNode] = await getChildren();
    const [nested] = await getChildren(rootNode!.id);
    const [leaf] = await getChildren(nested!.id);
    await updated.click({ button: "right" });
    await fixture.host.executeCommand("tree", "tree.remove");
    await expect(menu).toBeHidden();
    await expect(renamedBranch).toHaveCount(0);
    await expect(getChildren(nested!.id)).resolves.toEqual([]);
    expect(
      await fixture.host.executeCommand("tree", "__tree.selection.fixture.tree", [leaf!.id]),
    ).toBe(false);
    await fixture.host.executeCommand("tree", "__tree.execute.fixture.tree", leaf!.id);
    expect(await fixture.host.executeCommand("tree", "tree.result")).toMatchObject({
      invocations: 3,
      selection: [],
      selections: [["Fixture branch"], ["Fixture item"], []],
    });
  } finally {
    await fixture.dispose("tree");
    await page.evaluate(async () =>
      (await import("/tests/vscode-tree.fixture.ts")).closeTreeFixture(),
    );
    rmSync(root, { recursive: true, force: true });
  }
  expect(fixture.errors).toEqual([]);
  expect(await getBrowserErrors()).toEqual([]);
});
