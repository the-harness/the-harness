import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { expect, test } from "./fixtures.ts";

test("background workspace tab events retain an active empty editor group", async ({ page }) => {
  const root = mkdtempSync(join(resolve("temp/artifacts"), "background-tabs-"));
  try {
    const extension = join(root, "probe");
    mkdirSync(extension);
    writeFileSync(join(extension, "package.json"), JSON.stringify({ publisher: "audit", name: "background-tabs", version: "1.0.0", main: "extension.cjs", activationEvents: ["onCommand:audit.observeBackgroundTabs"] }));
    writeFileSync(join(extension, "extension.cjs"), `
  const vscode = require('vscode');
  exports.activate = context => {
    const events = [];
    const read = () => { try {
      const group = vscode.window.tabGroups.activeTabGroup;
      return { active: group.isActive, tabs: group.tabs.length, groups: vscode.window.tabGroups.all.length };
    } catch (error) { return { error: error.message }; } };
    context.subscriptions.push(
      vscode.workspace.registerTextDocumentContentProvider('audit-background', { provideTextDocumentContent: () => 'background editor' }),
      vscode.commands.registerCommand('audit.observeBackgroundTabs', async () => { const doc = await vscode.workspace.openTextDocument(vscode.Uri.parse('audit-background:/editor.txt')); await vscode.window.showTextDocument(doc, { preview: false }); return true; }),
      vscode.commands.registerCommand('audit.readBackgroundTabs', () => ({ current: read(), windowActive: vscode.window.state.active, events })),
      vscode.window.tabGroups.onDidChangeTabs(() => events.push(read()))
    );
  };
  `);
    await page.goto("/");
    await expect(page.getByRole("button", { name: "Open command palette", exact: true })).toBeVisible();
    const state = await page.evaluate(async directory => (await import("/tests/vscode-background-tabs.fixture.ts")).prepare(directory), root);
    await page.evaluate(async root => (await import("/tests/vscode-background-tabs.fixture.ts")).switchWorkspace(root), root);
    await expect.poll(() => page.evaluate(async id => (await import("/tests/vscode-background-tabs.fixture.ts")).read(id), state.sessionId)).toMatchObject({ current: { active: true, tabs: 0, groups: 1 }, windowActive: false });
    const background = await page.evaluate(async id => (await import("/tests/vscode-background-tabs.fixture.ts")).read(id), state.sessionId) as { events: { error?: string }[] };
    expect(background.events.length).toBeGreaterThan(0);
    expect(background.events.every(event => !event.error)).toBe(true);
    expect(background.events.at(-1)).toMatchObject({ active: true, tabs: 0, groups: 1 });
    await page.evaluate(async id => (await import("/tests/vscode-background-tabs.fixture.ts")).restore(id), state.conversationId);
    await expect.poll(() => page.evaluate(async id => (await import("/tests/vscode-background-tabs.fixture.ts")).read(id), state.sessionId)).toMatchObject({ current: { active: true, tabs: 0, groups: 1 }, windowActive: true });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
