import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium, expect, test } from "./fixtures.ts";

test.use({ screenshot: "only-on-failure" });

const builtins = process.env.HARNESS_VSCODE_BUILTINS_DIR ?? "/Applications/Visual Studio Code.app/Contents/Resources/app/extensions";

test("real debug sessions project workspace contexts through switches, parallel hosts and remaining-session fallback", async ({ page }) => {
  test.skip(!existsSync(join(builtins, "ms-vscode.js-debug/package.json")), "Official JavaScript debugger is not installed");
  test.setTimeout(120_000);
  const artifacts = join(process.cwd(), "temp/artifacts/debug-contexts");
  mkdirSync(artifacts, { recursive: true });
  const root = mkdtempSync(join(artifacts, "real-"));
  const first = join(root, "first"), second = join(root, "second"), extensions = join(root, "extensions");
  for (const folder of [first, second, extensions]) mkdirSync(folder);
  for (const folder of [first, second]) {
    writeFileSync(join(folder, "app.js"), "setInterval(() => Math.sqrt(42), 10);\n");
    writeFileSync(join(folder, "package.json"), JSON.stringify({ name: "context-target", main: "app.js" }));
  }
  for (const id of ["javascript", "ms-vscode.js-debug"]) cpSync(join(builtins, id), join(extensions, id), { recursive: true });
  const probe = join(extensions, "projection-probe");
  mkdirSync(probe);
  writeFileSync(join(probe, "package.json"), JSON.stringify({ publisher: "harness", name: "projection-probe", version: "1.0.0", main: "entry.cjs", activationEvents: ["onStartupFinished"] }));
  writeFileSync(join(probe, "entry.cjs"), `
const v = require('vscode'), http = require('node:http');
exports.activate = async context => {
  const sessions = new Map(); let server; let loaded = false;
  context.subscriptions.push(v.debug.onDidStartDebugSession(s => sessions.set(s.id, s)), v.debug.onDidTerminateDebugSession(s => sessions.delete(s.id)));
  const roots = () => [...sessions.values()].filter(s => !s.parentSession);
  context.subscriptions.push(v.commands.registerCommand('projection.node', async () => {
    await v.debug.startDebugging(v.workspace.workspaceFolders[0], { type: 'pwa-node', request: 'launch', name: 'Projection Node', program: v.Uri.joinPath(v.workspace.workspaceFolders[0].uri, 'app.js').fsPath, runtimeExecutable: process.execPath, console: 'internalConsole' });
    return roots().find(s => s.type === 'pwa-node').id;
  }));
  context.subscriptions.push(v.commands.registerCommand('projection.chrome', async executable => {
    server = http.createServer((request, response) => response.end('LOCAL_PROJECTION_BROWSER'));
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    await v.debug.startDebugging(v.workspace.workspaceFolders[0], { type: 'pwa-chrome', request: 'launch', name: 'Projection Chrome', browserLaunchLocation: 'workspace', runtimeExecutable: executable, runtimeArgs: ['--headless', '--no-sandbox', '--disable-background-networking', '--no-first-run'], userDataDir: v.Uri.joinPath(v.workspace.workspaceFolders[0].uri, 'chrome-profile').fsPath, url: 'http://127.0.0.1:' + server.address().port + '/' });
    return roots().find(s => s.type === 'pwa-chrome').id;
  }));
  context.subscriptions.push(v.commands.registerCommand('projection.stop', id => v.debug.stopDebugging(sessions.get(id))));
  context.subscriptions.push(v.commands.registerCommand('projection.stopAll', async () => { for (const session of roots().reverse()) await v.debug.stopDebugging(session); if (server) await new Promise(resolve => server.close(resolve)); server = undefined; }));
  context.subscriptions.push(v.commands.registerCommand('projection.ready', () => loaded));
  await v.extensions.getExtension('ms-vscode.js-debug').activate(); loaded = true;
};
`);
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.goto("/");
  await page.getByText("Search commands", { exact: true }).waitFor();
  await page.evaluate(async extensions => (await import("/tests/vscode-debug-contexts.fixture.ts")).scan(extensions), extensions);
  const create = (root: string, name: string) => page.evaluate(async ({ root, name }) => (await import("/tests/vscode-debug-contexts.fixture.ts")).create(root, name), { root, name });
  const select = (id: string) => page.evaluate(async id => (await import("/tests/vscode-debug-contexts.fixture.ts")).select(id), id);
  const ready = async (root: string) => {
    let last: string | undefined, stable = 0;
    await expect.poll(async () => {
      const id = await page.evaluate(async root => (await import("/tests/vscode-virtual-workbench.fixture.ts")).activeHost(root), root);
      stable = id && id === last ? stable + 1 : 0;
      last = id;
      return stable >= 2;
    }, { timeout: 15_000 }).toBe(true);
    return last!;
  };
  const execute = (host: string, command: string, args: unknown[] = []) => page.evaluate(async ({ host, command, args }) => (await import("/tests/vscode-virtual-workbench.fixture.ts")).execute(host, command, args), { host, command, args });
  const state = () => page.evaluate(async () => (await import("/tests/vscode-debug-contexts.fixture.ts")).state());
  const browserTree = page.getByRole("tree", { name: "jsBrowserBreakpoints", exact: true });
  const showDebug = async () => {
    const button = page.getByRole("button", { name: "Run and Debug", exact: true });
    if (await button.getAttribute("aria-expanded") !== "true") await button.click();
    await expect(page.getByRole("heading", { name: "Run and Debug", exact: true })).toBeVisible();
  };
  const cleanupHosts = new Set<string>();
  try {
    const a = await create(first, "Projection A"), hostA = await ready(first);
    cleanupHosts.add(hostA);
    await expect.poll(() => execute(hostA, "projection.ready").catch(() => false)).toBe(true);
    await execute(hostA, "projection.chrome", [chromium.executablePath()]);
    await expect.poll(state).toEqual({ debugType: "pwa-chrome", inDebugMode: true });
    await showDebug();
    await expect(browserTree).toBeVisible();
    await page.screenshot({ path: join(root, "chrome-context-visible.png") });
    const b = await create(second, "Projection B"), hostB = await ready(second);
    cleanupHosts.add(hostB);
    await expect.poll(state).toEqual({ debugType: null, inDebugMode: false });
    await expect.poll(() => execute(hostB, "projection.ready").catch(() => false)).toBe(true);
    await execute(hostB, "projection.node");
    await showDebug();
    await expect.poll(state).toEqual({ debugType: "pwa-node", inDebugMode: true });
    await expect(browserTree).toHaveCount(0);
    await page.screenshot({ path: join(root, "node-negative-context.png") });
    await select(a); await ready(first); await showDebug();
    await expect.poll(state).toEqual({ debugType: "pwa-chrome", inDebugMode: true });
    await expect(browserTree).toBeVisible();
    const temporaryNode = await execute(hostA, "projection.node");
    await expect.poll(state).toEqual({ debugType: "pwa-node", inDebugMode: true });
    await expect(browserTree).toHaveCount(0);
    await execute(hostA, "projection.stop", [temporaryNode]);
    await expect.poll(state).toEqual({ debugType: "pwa-chrome", inDebugMode: true });
    await expect(browserTree).toBeVisible();
    await select(b); await ready(second); await showDebug();
    await expect.poll(state).toEqual({ debugType: "pwa-node", inDebugMode: true });
    await execute(hostA, "projection.stopAll");
    await expect.poll(state).toEqual({ debugType: "pwa-node", inDebugMode: true });
    await select(a); await ready(first); await showDebug();
    await expect.poll(state).toEqual({ debugType: null, inDebugMode: false });
    await expect(browserTree).toHaveCount(0);
    await select(b); await ready(second); await showDebug();
    await expect.poll(state).toEqual({ debugType: "pwa-node", inDebugMode: true });
    await execute(hostB, "projection.stopAll");
    await expect.poll(state).toEqual({ debugType: null, inDebugMode: false });
    expect(errors).toEqual([]);
    writeFileSync(join(root, "result.json"), JSON.stringify({ contextsCleared: await state(), errors, scenarios: ["Chrome entry/exit", "Node negative", "workspace switch", "parallel workspace hosts", "remaining session fallback", "background termination"] }, null, 2));
    console.log("DEBUG_CONTEXT_EVIDENCE", root);
  } finally {
    for (const host of cleanupHosts) await execute(host, "projection.stopAll").catch(() => undefined);
      rmSync(root, { recursive: true, force: true });
}
});
