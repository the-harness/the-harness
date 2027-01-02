import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { expect, test } from "./fixtures.ts";

test("extensions see an empty active editor group when only Harness chat is open", async ({ page }) => {
  test.setTimeout(120_000);
  const root = mkdtempSync(join(resolve("temp/artifacts"), "chat-only-tabs-"));
  try {
    const extension = join(root, "probe");
    mkdirSync(extension);
    writeFileSync(join(extension, "package.json"), JSON.stringify({ publisher: "audit", name: "chat-tabs", version: "1.0.0", main: "extension.cjs", activationEvents: ["onCommand:audit.chatTabs"] }));
    writeFileSync(join(extension, "extension.cjs"), `
  const vscode = require('vscode');
  exports.activate = context => context.subscriptions.push(vscode.commands.registerCommand('audit.chatTabs', async () => {
    const groups = vscode.window.tabGroups;
    const active = groups.activeTabGroup;
    const closed = await groups.close(active);
    return { groupCount: groups.all.length, isActive: active.isActive, viewColumn: active.viewColumn, tabs: active.tabs.length, hasActiveTab: active.activeTab !== undefined, closed };
  }));
  `);
    await page.goto("/");
    const palette = page.getByRole("button", { name: "Open command palette", exact: true });
    await expect(palette).toBeVisible({ timeout: 80_000 });
    await palette.press("ControlOrMeta+n");
    await expect(page.getByRole("textbox", { name: "Message Harness" })).toBeVisible({ timeout: 30_000 });
    const result = await page.evaluate(async directory => (await import("/tests/vscode-chat-only-tabs.fixture.ts")).readChatOnlyTabs(directory), root);
    expect(result).toEqual({ groupCount: 1, isActive: true, viewColumn: 1, tabs: 0, hasActiveTab: false, closed: true });
    await expect(page.getByRole("textbox", { name: "Message Harness" })).toBeVisible({ timeout: 30_000 });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
