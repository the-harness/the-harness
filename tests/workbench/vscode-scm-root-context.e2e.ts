import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, waitForWorkbench } from "./fixtures.ts";

test("SCM root menu contexts preserve URI values and stay scoped to each provider", async ({ page }) => {
  const artifacts = join(import.meta.dirname, "../../temp/artifacts");
  mkdirSync(artifacts, { recursive: true });
  const root = mkdtempSync(join(artifacts, "scm-root-context-"));
  const workspace = join(root, "workspace");
  const extensions = join(root, "extensions");
  const extension = join(extensions, "root-context");
  mkdirSync(workspace);
  mkdirSync(extension, { recursive: true });
  const commands = [
    { command: "rootContext.allowed", title: "Allowed repository" },
    { command: "rootContext.custom", title: "Custom URI repository" },
    { command: "rootContext.none", title: "Repository without root" },
  ];
  const entries = [
    { command: commands[0]!.command, when: "scmProvider == root-fixture && scmProviderHasRootUri && scmProviderRootUri in rootContext.allowedRoots" },
    { command: commands[1]!.command, when: "scmProvider == root-fixture && scmProviderHasRootUri && scmProviderRootUri == 'scm-test://authority/repository?branch%3Dfeature#head'" },
    { command: commands[2]!.command, when: "scmProvider == root-fixture && !scmProviderHasRootUri && !scmProviderRootUri" },
  ];
  writeFileSync(join(extension, "package.json"), JSON.stringify({
    name: "root-context", publisher: "test", version: "1.0.0", main: "extension.cjs",
    activationEvents: ["onCommand:rootContext.install"],
    contributes: { commands, menus: Object.fromEntries([
      "scm/title", "scm/resourceGroup/context", "scm/resourceState/context",
    ].map((menu) => [menu, entries])) },
  }));
  writeFileSync(join(extension, "extension.cjs"), `
const v = require('vscode');
exports.activate = ({ subscriptions }) => {
  const calls = [], targets = new WeakMap(), roots = [];
  const record = target => calls.push(targets.get(target) || 'wrong');
  subscriptions.push(v.commands.registerCommand('rootContext.install', async workspace => {
    roots.push(v.Uri.file(workspace + '/repo one'), v.Uri.parse('scm-test://authority/repository?branch=feature#head'));
    for (const [index, label] of ['First', 'Second', 'Rootless'].entries()) {
      const source = v.scm.createSourceControl('root-fixture', label, roots[index]);
      const group = source.createResourceGroup('changes', 'Changes');
      const resource = { resourceUri: v.Uri.file(workspace + '/file-' + index + '.txt') };
      group.resourceStates = [resource];
      for (const [kind, target] of [['source', source], ['group', group], ['resource', resource]])
        targets.set(target, label + ':' + kind);
      subscriptions.push(source);
    }
    await v.commands.executeCommand('setContext', 'rootContext.allowedRoots', [roots[0]]);
  }), v.commands.registerCommand('rootContext.allowSecond', () =>
    v.commands.executeCommand('setContext', 'rootContext.allowedRoots', [roots[1]])),
    v.commands.registerCommand('rootContext.calls', () => calls),
    ...['allowed', 'custom', 'none'].map(id => v.commands.registerCommand('rootContext.' + id, record)));
};
`);
  try {
    await page.goto("/");
    await waitForWorkbench(page);
    await expect(page.getByRole("button", { name: "Open command palette" })).toBeVisible();
    await page.evaluate(async ({ workspace, extensions }) =>
      (await import("/tests/vscode-virtual-workbench.fixture.ts")).scanAndOpen(workspace, extensions, true),
    { workspace, extensions });
    await page.getByRole("treeitem", { name: "New workspace, has actions", exact: true }).last()
      .getByRole("button", { name: "New conversation here", exact: true }).click();
    const host = () => page.evaluate(async (workspace) =>
      (await import("/tests/vscode-virtual-workbench.fixture.ts")).activeHost(workspace), workspace);
    await expect.poll(host).toBeTruthy();
    const sessionId = (await host())!;
    const execute = (command: string, args: unknown[] = []) => page.evaluate(async (input) =>
      (await import("/tests/vscode-virtual-workbench.fixture.ts")).execute(input.sessionId, input.command, input.args),
    { sessionId, command, args });
    await execute("rootContext.install", [workspace]);
    expect(await execute("rootContext.calls")).toEqual([]);
    await page.getByRole("button", { name: "Changes", exact: true }).click();
    await expect(page.locator(".scm-provider")).toHaveCount(3);
    const calls: string[] = [];
    for (const [label, allowed, custom, rootless] of [
      ["First", true, false, false], ["Second", false, true, false],
      ["Rootless", false, false, true], ["First", true, false, false],
    ] as const) {
      const provider = page.locator(".scm-provider").filter({ hasText: label });
      for (const [kind, target] of [
        ["source", provider.locator(".scm-header")],
        ["group", provider.locator(".scm-group-title")],
        ["resource", provider.locator(".scm-resource-item")],
      ] as const) {
        await target.click({ button: "right" });
        const menu = page.getByRole("menu", { name: "Source Control actions" });
        for (const [name, visible] of [
          ["Allowed repository", allowed], ["Custom URI repository", custom], ["Repository without root", rootless],
        ] as const) await expect(menu.getByRole("menuitem", { name, exact: true })).toHaveCount(visible ? 1 : 0);
        const title = allowed ? "Allowed repository" : custom ? "Custom URI repository" : "Repository without root";
        await menu.getByRole("menuitem", { name: title, exact: true }).click();
        calls.push(`${label}:${kind}`);
        await expect.poll(() => execute("rootContext.calls")).toEqual(calls);
      }
    }
    await execute("rootContext.allowSecond");
    for (const [label, visible] of [["First", false], ["Second", true], ["Rootless", false]] as const) {
      await page.locator(".scm-provider").filter({ hasText: label }).locator(".scm-header").click({ button: "right" });
      await expect(page.getByRole("menu", { name: "Source Control actions" })
        .getByRole("menuitem", { name: "Allowed repository", exact: true })).toHaveCount(visible ? 1 : 0);
      await page.keyboard.press("Escape");
    }
  } finally {
    await page.evaluate(async () =>
      (await import("/tests/vscode-virtual-workbench.fixture.ts")).removeExtension("test.root-context"));
    rmSync(root, { recursive: true, force: true });
  }
});
