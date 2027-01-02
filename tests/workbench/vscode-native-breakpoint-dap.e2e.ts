import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "./fixtures.ts";

const builtins = "/Applications/Visual Studio Code.app/Contents/Resources/app/extensions";

test("native F9 and gutter breakpoints stop the official Node adapter", async ({ page }) => {
  test.skip(!existsSync(join(builtins, "ms-vscode.js-debug/package.json")), "Official debugger is not installed");
  test.setTimeout(120_000);
  const root = mkdtempSync(join(process.cwd(), "temp/artifacts/native-breakpoint-dap-"));
  try {
    const extensions = join(root, "extensions");
    mkdirSync(extensions);
    for (const id of ["javascript", "ms-vscode.js-debug"]) cpSync(join(builtins, id), join(extensions, id), { recursive: true });
    const file = join(root, "app.js"), stopped = join(root, "stopped.json");
    writeFileSync(join(root, "package.json"), JSON.stringify({ name: "native-breakpoint-dap", main: "app.js" }));
    writeFileSync(file, 'const value = 40;\nconsole.log("NATIVE_BREAKPOINT_RESULT", value + 2);\n');
    const probe = join(extensions, "probe");
    mkdirSync(probe);
    writeFileSync(join(probe, "package.json"), JSON.stringify({ publisher: "harness", name: "native-breakpoint-observer", version: "1.0.0", main: "entry.cjs", activationEvents: ["onStartupFinished"] }));
    writeFileSync(join(probe, "entry.cjs"), `
  const v = require("vscode"), fs = require("node:fs");
  exports.activate = async context => {
    context.subscriptions.push(v.debug.registerDebugAdapterTrackerFactory("*", {
      createDebugAdapterTracker(session) { return { onDidSendMessage(message) {
        if (message.event === "stopped") void session.customRequest("stackTrace", { threadId: message.body.threadId }).then(stack => {
          if (stack.stackFrames[0]?.source?.path === ${JSON.stringify(file)}) fs.writeFileSync(${JSON.stringify(stopped)}, JSON.stringify({ reason: message.body.reason, frames: stack.stackFrames }));
        });
      } }; }
    }));
    context.subscriptions.push(v.commands.registerCommand("harness.nativeBreakpoint.cleanup", () => v.debug.stopDebugging()));
    await v.extensions.getExtension("ms-vscode.js-debug").activate();
  };
  `);
    page.on("pageerror", error => console.log("BROWSER_ERROR", error.message));
    await page.goto("/");
    await page.getByText("Search commands", { exact: true }).waitFor();
    await page.evaluate(async ({ root, extensions }) => (await import("/tests/vscode-virtual-workbench.fixture.ts")).scanAndOpen(root, extensions, true), { root, extensions });
    await page.waitForFunction(async root => Boolean((await import("/tests/vscode-virtual-workbench.fixture.ts")).activeHost(root)), root);
    await page.evaluate(async root => (await import("/tests/vscode-builtin-startup.fixture.ts")).openDocument(root, "app.js"), root);
    await page.waitForFunction(async root => Boolean((await import("/tests/vscode-virtual-workbench.fixture.ts")).activeHost(root)), root);
    await page.locator(".monaco-editor:visible .view-lines").first().click({ position: { x: 80, y: 12 } });
    await page.keyboard.press("Control+Home");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("F9");
    const glyph = page.locator(".harness-breakpoint:not(.disabled)");
    await expect(glyph).toHaveCount(1);
    await glyph.click();
    await expect(glyph).toHaveCount(0);
    await page.locator(".monaco-editor:visible .view-lines").first().click({ position: { x: 80, y: 12 } });
    await page.keyboard.press("Control+Home");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("F9");
    await expect(glyph).toHaveCount(1);
    await page.getByRole("button", { name: "Open command palette", exact: true }).click();
    await page.getByRole("combobox", { name: "Search commands" }).fill(">Debug: Start (pwa-node)");
    await expect(page.getByRole("option", { name: "Debug: Start (pwa-node)", exact: true })).toBeVisible({ timeout: 15_000 });
    await page.getByRole("option", { name: "Debug: Start (pwa-node)", exact: true }).click();
    await expect.poll(() => existsSync(stopped), { timeout: 30_000 }).toBe(true);
    const result = JSON.parse(readFileSync(stopped, "utf8"));
    expect(result.reason).toBe("breakpoint");
    expect(result.frames[0]).toMatchObject({ line: 2, source: { path: file } });
    await page.getByRole("button", { name: "Run and Debug", exact: true }).click();
    writeFileSync(join(root, "paused-workbench.txt"), await page.locator("body").ariaSnapshot());
    await page.screenshot({ path: join(root, "paused-workbench.png") });
    await page.evaluate(async () => { const f = await import("/tests/vscode-virtual-workbench.fixture.ts"); await f.execute(f.activeHost()!, "harness.nativeBreakpoint.cleanup", []); });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
