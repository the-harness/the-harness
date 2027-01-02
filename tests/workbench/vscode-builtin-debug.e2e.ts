import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { captureBrowserErrors } from "../helpers/browser-errors.ts";
import { expect, test } from "./fixtures.ts";

const builtins =
  process.env.HARNESS_VSCODE_BUILTINS_DIR ??
  "/Applications/Visual Studio Code.app/Contents/Resources/app/extensions";

interface Observation {
  started: string[];
  stopped: string[];
  output: string[];
  live: string[];
  terminals: number;
}

test("official server-ready opens the local debuggee page and cleans up its session", async ({ page, context }) => {
  const required = ["debug-server-ready", "ms-vscode.js-debug", "javascript"];
  test.skip(required.some((id) => !existsSync(join(builtins, id, "package.json"))),
    "Install the official VS Code desktop extensions to exercise JavaScript debugging");
  test.setTimeout(90_000);
  const browserErrors = await captureBrowserErrors(page);
  const artifacts = fileURLToPath(new URL("../../temp/artifacts/", import.meta.url));
  mkdirSync(artifacts, { recursive: true });
  const root = mkdtempSync(join(artifacts, "builtin-server-ready-"));
  try {
    const workspace = join(root, "workspace");
    const extensions = join(root, "extensions");
    const stateFile = join(workspace, "state.json");
    mkdirSync(workspace);
    mkdirSync(extensions);
    for (const id of required) cpSync(join(builtins, id), join(extensions, id), { recursive: true });
    writeFileSync(join(workspace, "server.cjs"), `
  const http = require("node:http");
  const fs = require("node:fs");
  const path = require("node:path");
  const state = { pid: process.pid, inspector: require("node:inspector").url(), requests: [] };
  const save = () => fs.writeFileSync(path.join(__dirname, "state.json"), JSON.stringify(state));
  const server = http.createServer((request, response) => {
    state.requests.push(request.url);
    save();
    console.log("SERVER_READY_REQUEST " + request.url);
    response.setHeader("Connection", "close");
    response.end("Official server-ready reached the workbench");
  });
  server.listen(0, "127.0.0.1", () => {
    state.port = server.address().port;
    save();
    console.log("Local debugger value", state.inspector ? 42 : 0);
    console.log("Local server listening on port " + state.port);
  });
  setTimeout(() => server.close(), 45000).unref();
  `);
    const probe = join(extensions, "server-ready-fixture");
    mkdirSync(probe);
    writeFileSync(join(probe, "package.json"), JSON.stringify({
      name: "server-ready-fixture", publisher: "harness", version: "1.0.0", main: "entry.cjs",
      contributes: { commands: [{ command: "debugFixture.startLocalServer", title: "Start fixture server" }] },
    }));
    writeFileSync(join(probe, "entry.cjs"), `
  const vscode = require("vscode");
  exports.activate = context => {
    const observed = { started: [], stopped: [], output: [] };
    const live = new Map();
    context.subscriptions.push(vscode.debug.registerDebugAdapterTrackerFactory("*", {
      createDebugAdapterTracker() {
        return { onDidSendMessage(message) {
          if (message.type === "event" && message.event === "output" && message.body?.category !== "telemetry")
            observed.output.push(message.body?.output ?? "");
        } };
      }
    }));
    context.subscriptions.push(vscode.debug.onDidStartDebugSession(session => {
      live.set(session.id, session); observed.started.push(session.id);
    }));
    context.subscriptions.push(vscode.debug.onDidTerminateDebugSession(session => {
      live.delete(session.id); observed.stopped.push(session.id);
    }));
    context.subscriptions.push(vscode.commands.registerCommand("debugFixture.inspect", () => ({
      ...observed, live: [...live.keys()], terminals: vscode.window.terminals.length
    })));
    context.subscriptions.push(vscode.commands.registerCommand("debugFixture.stop", async () => {
      for (const session of [...live.values()]) await vscode.debug.stopDebugging(session);
    }));
    context.subscriptions.push(vscode.commands.registerCommand("debugFixture.startLocalServer", () => {
      require("node:fs").appendFileSync(${JSON.stringify(join(root, "attempts.log"))}, JSON.stringify({at:"command",roots:vscode.workspace.workspaceFolders.map(f=>f.uri.fsPath)})+"\\n");
      const folder = vscode.workspace.workspaceFolders[0];
      return vscode.debug.startDebugging(folder, {
        type: "pwa-node", request: "launch", name: "Local server",
        runtimeExecutable: process.execPath,
        program: vscode.Uri.joinPath(folder.uri, "server.cjs").fsPath,
        console: "internalConsole",
        serverReadyAction: {
          action: "openExternally",
          pattern: "Local server listening on port ([0-9]+)",
          uriFormat: "http://127.0.0.1:%s"
        }
      });
    }));
  };
  `);
    await page.goto("/");
    await expect(page.getByText("Search commands", { exact: true })).toBeVisible();
    await page.evaluate(async ({ workspace, extensions }) =>
      (await import("/tests/vscode-virtual-workbench.fixture.ts")).scanAndOpen(workspace, extensions, true),
      { workspace, extensions });
    const activeHost = () => page.evaluate(async root =>
      (await import("/tests/vscode-virtual-workbench.fixture.ts")).activeHost(root), workspace);
    await expect.poll(activeHost).toBeTruthy();
    const sessionId = (await activeHost())!;
    const execute = (command: string) => page.evaluate(async ({ sessionId, command }) =>
      (await import("/tests/vscode-virtual-workbench.fixture.ts")).execute(sessionId, command, []),
      { sessionId, command });
    const observe = async () => await execute("debugFixture.inspect") as Observation;
    const projection = await page.evaluate(async () => (await import("/tests/vscode-server-ready.fixture.ts")).holdRegistrations("debugFixture."));
    const setup = await page.evaluate(async () => (await import("/tests/vscode-server-ready.fixture.ts")).state());
    let local: Awaited<ReturnType<typeof context.newPage>> | undefined;
    let state: { pid: number; inspector: string; port: number; requests: string[] } | undefined;
    try {
      const opened = context.waitForEvent("page", { timeout: 30_000 });
      await page.getByRole("button", { name: "Open command palette", exact: true }).click();
      await page.getByRole("combobox", { name: "Search commands" }).fill(">Start fixture server");
      await page.getByRole("option", { name: "Start fixture server", exact: true }).click();
      local = await opened;
      expect(await page.evaluate(async () => (await import("/tests/vscode-server-ready.fixture.ts")).hasCommand("debugFixture.startLocalServer"))).toBe(false);
      await expect.poll(() => page.evaluate(async id => (await import("/tests/vscode-server-ready.fixture.ts")).registrationState(id), projection)).toMatchObject({seen: expect.arrayContaining(["debugFixture.startLocalServer"])});
      state = JSON.parse(readFileSync(stateFile, "utf8"));
      expect(state!.inspector).toMatch(/^ws:\/\/127\.0\.0\.1:/);
      await expect(local).toHaveURL(`http://127.0.0.1:${state!.port}/`);
      await expect(local.locator("body")).toHaveText("Official server-ready reached the workbench");
      await local.screenshot({ path: join(root, "local-page.png") });
      await expect.poll(async () => (await observe()).output.join("")).toContain("SERVER_READY_REQUEST /");
      await page.evaluate(async () => (await import("/tests/vscode-server-ready.fixture.ts")).showOutput());
      await page.getByLabel("Output Channel", { exact: true }).selectOption({ label: "Debug Console" });
      const output = page.getByLabel("Output content", { exact: true });
      await expect(output).toContainText("Local debugger value 42");
      await expect(output).toContainText(`Local server listening on port ${state!.port}`);
      await page.screenshot({ path: join(root, "debug-console.png") });
      const running = await observe();
      expect(running.started.length).toBeGreaterThan(0);
      expect([...running.live].sort()).toEqual([...running.started].sort());
      expect(running.terminals).toBe(0);
      writeFileSync(join(root, "running.json"), JSON.stringify({
        url: local.url(), body: await local.locator("body").innerText(), state, running,
        trigger: "Command palette -> fixture command -> official JavaScript DAP -> official serverReadyAction -> real browser page",
      }, null, 2));
    } finally {
      await page.evaluate(async () => (await import("/tests/vscode-server-ready.fixture.ts")).reset());
      await local?.close();
      writeFileSync(join(root, "diagnostic.json"), JSON.stringify({ setup, current:await page.evaluate(async () => (await import("/tests/vscode-server-ready.fixture.ts")).state()), observed:await observe(), aria:await page.locator("body").ariaSnapshot() },null,2));
      await execute("debugFixture.stop");
      await expect.poll(async () => (await observe()).live).toEqual([]);
      const stopped = await observe();
      expect([...stopped.stopped].sort()).toEqual([...stopped.started].sort());
      if (state) {
        await expect.poll(() => {
          try { process.kill(state!.pid, 0); return true; } catch { return false; }
        }).toBe(false);
        await expect.poll(() => fetch(`http://127.0.0.1:${state!.port}/`, { signal: AbortSignal.timeout(1000) })
          .then(() => true, () => false)).toBe(false);
      }
      expect(context.pages()).toEqual([page]);
      writeFileSync(join(root, "cleanup.json"), JSON.stringify({
        stopped, debuggeeExited: state ? true : undefined, portClosed: state ? true : undefined,
        remainingPages: context.pages().map(page => page.url()), browserErrors: await browserErrors(),
      }, null, 2));
    }
    expect(await browserErrors()).toEqual([]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
