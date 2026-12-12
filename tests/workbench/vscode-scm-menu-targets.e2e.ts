import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "./fixtures.ts";

test("contributed SCM menus use provider IDs and retain extension target identity", async ({ page }) => {
  const artifacts = fileURLToPath(new URL("../../temp/artifacts/", import.meta.url));
  mkdirSync(artifacts, { recursive: true });
  const root = mkdtempSync(join(artifacts, "scm-menu-targets-"));
  const workspace = join(root, "workspace");
  const extensions = join(root, "extensions");
  const extension = join(extensions, "menu-targets");
  mkdirSync(workspace);
  mkdirSync(extension, { recursive: true });
  writeFileSync(join(extension, "package.json"), JSON.stringify({
    name: "menu-targets", publisher: "test", version: "1.0.0", main: "extension.cjs",
    activationEvents: ["onCommand:menuTargets.install"],
    contributes: {
      commands: [{ command: "menuTargets.inspect", title: "Inspect extension target" }],
      menus: {
        "scm/sourceControl": [{ command: "menuTargets.inspect", when: "scmProvider == menu-fixture && scmProviderContext == worktree" }],
        "scm/resourceGroup/context": [{ command: "menuTargets.inspect", when: "scmProvider == menu-fixture && scmResourceGroup == changes" }],
        "scm/resourceState/context": [{ command: "menuTargets.inspect", when: "scmProvider == menu-fixture && scmResourceGroup == changes && scmResourceState == modified" }],
      },
    },
  }));
  writeFileSync(join(extension, "extension.cjs"), `
const v = require('vscode');
exports.activate = ({ subscriptions }) => {
  let source, group, resource;
  const calls = [];
  subscriptions.push(
    v.commands.registerCommand('menuTargets.install', root => {
      source = v.scm.createSourceControl('menu-fixture', 'Menu Fixture', v.Uri.file(root));
      source.contextValue = 'worktree';
      group = source.createResourceGroup('changes', 'Fixture Changes');
      resource = { resourceUri: v.Uri.file(root + '/file.txt'), contextValue: 'modified' };
      resource.self = resource;
      group.resourceStates = [resource];
      subscriptions.push(source);
    }),
    v.commands.registerCommand('menuTargets.inspect', target => {
      calls.push(target === source ? 'source' : target === group ? 'group' :
        target === resource && target.self === resource ? 'resource' : 'wrong');
    }),
    v.commands.registerCommand('menuTargets.calls', () => calls),
    v.commands.registerCommand('menuTargets.context', value => { source.contextValue = value; }),
  );
};
`);
  try {
    await page.goto("/");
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
    const execute = (command: string, args: unknown[] = []) => page.evaluate(async ({ sessionId, command, args }) =>
      (await import("/tests/vscode-virtual-workbench.fixture.ts")).execute(sessionId, command, args),
    { sessionId, command, args });
    await execute("menuTargets.install", [workspace]);
    await page.getByRole("button", { name: "Changes", exact: true }).click();
    const provider = page.locator(".scm-provider").filter({ hasText: "Menu Fixture" });
    const targets = [provider.locator(".scm-header"), provider.locator(".scm-group-title"),
      provider.getByRole("button", { name: "file.txt", exact: true })];
    for (const [index, target] of targets.entries()) {
      await target.click({ button: "right" });
      await page.getByRole("menu", { name: "Source Control actions" })
        .getByRole("menuitem", { name: "Inspect extension target", exact: true }).click();
      await expect.poll(() => execute("menuTargets.calls"))
        .toEqual(["source", "group", "resource"].slice(0, index + 1));
    }
    await execute("menuTargets.context", ["repository"]);
    await targets[0]!.click({ button: "right" });
    const inspect = page.getByRole("menu", { name: "Source Control actions" })
      .getByRole("menuitem", { name: "Inspect extension target", exact: true });
    await expect(inspect).toHaveCount(0);
    await page.keyboard.press("Escape");
    await execute("menuTargets.context", ["worktree"]);
    await targets[0]!.click({ button: "right" });
    await expect(inspect).toBeVisible();
    await inspect.click();
    await expect.poll(() => execute("menuTargets.calls"))
      .toEqual(["source", "group", "resource", "source"]);
  } finally {
    await page.evaluate(async () =>
      (await import("/tests/vscode-virtual-workbench.fixture.ts")).removeExtension("test.menu-targets"));
    rmSync(root, { recursive: true, force: true });
  }
});
