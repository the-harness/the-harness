import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "./fixtures.ts";

const builtins = process.env.HARNESS_VSCODE_EXTENSIONS_DIR ??
  "/Applications/Visual Studio Code.app/Contents/Resources/app/extensions";

test("official js-debug npm Script uses the native terminal fallback and pauses the real target", async ({ page }) => {
  test.setTimeout(120_000);
  test.skip(!existsSync(join(builtins, "ms-vscode.js-debug/package.json")), "Official JavaScript debugger bundle is not installed");
  const artifacts = join(import.meta.dirname, "../../temp/artifacts");
  mkdirSync(artifacts, { recursive: true });
  const root = mkdtempSync(join(artifacts, "npm-debug-"));
  const project = mkdtempSync("/tmp/harness-npm-debug-");
  try {
  const extensions = join(root, "extensions");
  const marker = join(project, "DEBUG_RESULT.json");
  const stopped = join(root, "stopped.json");
  mkdirSync(extensions);
  for (const id of ["javascript", "ms-vscode.js-debug"])
    symlinkSync(join(builtins, id), join(extensions, id));
  symlinkSync(join(builtins, "node_modules"), join(extensions, "node_modules"));
  writeFileSync(join(project, "package.json"), JSON.stringify({
    name: "npm-debug-fallback", version: "1.0.0", private: true,
    scripts: { fixture: "node debug.js" },
  }, null, 2));
  writeFileSync(join(project, ".npmrc"), [
    "offline=true", "audit=false", "fund=false", "update-notifier=false",
    "ignore-scripts=true", "global=false", `cache=${join(project, "npm-cache")}`,
  ].join("\n"));
  writeFileSync(join(project, "debug.js"), [
    'const fs = require("node:fs"), inspector = require("node:inspector");',
    'fs.writeFileSync("DEBUG_RESULT.json", JSON.stringify({ cwd: process.cwd(), inspector: !!inspector.url(), bootloader: process.env.NODE_OPTIONS?.includes("js-debug/src/bootloader.js") }));',
    'console.log("NPM_DEBUG_TARGET");',
    "debugger;",
    "setInterval(() => {}, 1000);",
  ].join("\n"));
  const probe = join(extensions, "observer");
  mkdirSync(probe);
  writeFileSync(join(probe, "package.json"), JSON.stringify({
    publisher: "harness", name: "npm-debug-observer", version: "1.0.0", main: "entry.cjs",
    activationEvents: ["onStartupFinished", "onCommand:harness.npmDebug.state", "onCommand:harness.npmDebug.cleanup"],
  }));
  writeFileSync(join(probe, "entry.cjs"), `
const v = require("vscode"), fs = require("node:fs");
exports.activate = context => {
  const sessions = new Map(), started = [], shellEvents = [];
  if (v.window.onDidChangeTerminalShellIntegration)
    context.subscriptions.push(v.window.onDidChangeTerminalShellIntegration(event => shellEvents.push(event)));
  context.subscriptions.push(v.debug.onDidStartDebugSession(session => {
    sessions.set(session.id, session); started.push({ id: session.id, name: session.name, type: session.type });
  }));
  context.subscriptions.push(v.debug.onDidTerminateDebugSession(session => sessions.delete(session.id)));
  context.subscriptions.push(v.debug.registerDebugAdapterTrackerFactory("*", {
    createDebugAdapterTracker(session) { return { onDidSendMessage(message) {
      if (message.event === "stopped") void session.customRequest("stackTrace", { threadId: message.body.threadId })
        .then(stack => {
          if (stack.stackFrames[0]?.source?.path === ${JSON.stringify(realpathSync(join(project, "debug.js")))}) fs.writeFileSync(${JSON.stringify(stopped)}, JSON.stringify({ sessionId: session.id, reason: message.body.reason, frames: stack.stackFrames }));
        });
    } }; }
  }));
  context.subscriptions.push(v.commands.registerCommand("harness.npmDebug.state", () => ({
    started, active: [...sessions.keys()], shellEvents: shellEvents.length,
    terminals: v.window.terminals.map(terminal => ({ name: terminal.name, hasShellIntegration: terminal.shellIntegration !== undefined })),
  })));
  context.subscriptions.push(v.commands.registerCommand("harness.npmDebug.cleanup", async () => {
    for (const session of sessions.values()) await v.debug.stopDebugging(session);
    for (const terminal of v.window.terminals) terminal.dispose();
  }));
};
`);
  const execute = (command: string) => page.evaluate(async command => {
    const fixture = await import("/tests/vscode-virtual-workbench.fixture.ts");
    return await fixture.execute(fixture.activeHost()!, command, []);
  }, command);
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("button", { name: "Open command palette", exact: true })).toBeVisible();
  await page.evaluate(async ({ project, extensions }) => {
    (await import("/tests/vscode-npm-debug.fixture.ts")).configureNpmDebug();
    await (await import("/tests/vscode-virtual-workbench.fixture.ts")).scanAndOpen(project, extensions, true);
    await (await import("/tests/vscode-builtin-languages.fixture.ts")).refreshContributions();
  }, { project, extensions });
  try {
    await expect(async () => page.evaluate(async project => {
      await (await import("/tests/vscode-builtin-languages.fixture.ts")).openDocument(`${project}/package.json`);
    }, project)).toPass({ timeout: 30_000 });
    await page.getByRole("button", { name: "Open command palette", exact: true }).click();
    await page.getByRole("combobox", { name: "Search commands", exact: true }).fill(">Debug: Debug npm Script");
    await page.getByRole("option", { name: "Debug: Debug npm Script", exact: true }).click();
    await expect.poll(() => existsSync(marker), { timeout: 30_000 }).toBe(true);
    expect(JSON.parse(readFileSync(marker, "utf8"))).toEqual({ cwd: realpathSync(project), inspector: true, bootloader: true });
    await expect.poll(() => existsSync(stopped), { timeout: 30_000 }).toBe(true);
    const pause = JSON.parse(readFileSync(stopped, "utf8"));
    expect(pause.frames[0]).toMatchObject({ line: 4, source: { path: realpathSync(join(project, "debug.js")) } });
    const state = await execute("harness.npmDebug.state") as {
      started: { id: string }[]; active: string[]; shellEvents: number;
      terminals: { name: string; hasShellIntegration: boolean }[];
    };
    expect(state.started.some(session => session.id === pause.sessionId)).toBe(true);
    expect(state.active).toContain(pause.sessionId);
    expect(state.shellEvents).toBe(0);
    expect(state.terminals).toContainEqual({ name: "JavaScript Debug Terminal", hasShellIntegration: false });
    writeFileSync(join(root, "observed.json"), JSON.stringify({ marker: JSON.parse(readFileSync(marker, "utf8")), pause, state }, null, 2));
    await page.screenshot({ path: join(root, "npm-debug-result.png") });
  } finally {
    await execute("harness.npmDebug.cleanup");
  }
  await expect.poll(async () => await execute("harness.npmDebug.state")).toMatchObject({ active: [], terminals: [] });
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(project, { recursive: true, force: true });
  }
});
