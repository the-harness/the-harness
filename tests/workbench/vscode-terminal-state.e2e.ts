import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { expect, test } from "./fixtures.ts";
import { createWebServer as createServer } from "../../apps/web/server.ts";
import { createBuiltinLanguageHost } from "../helpers/builtin-languages.ts";
import { captureBrowserErrors } from "../helpers/browser-errors.ts";

test("headless extension sendText and actual Xterm input execute in the PTY and update terminal state once", async ({
  page,
}) => {
  test.setTimeout(60_000);
  page.setDefaultTimeout(10_000);
  const artifacts = resolve("temp/artifacts");
  mkdirSync(artifacts, { recursive: true });
  const root = mkdtempSync(join(artifacts, "terminal-state-browser-"));
  const extension = join(root, "extensions/probe");
  mkdirSync(extension, { recursive: true });
  writeFileSync(
    join(extension, "package.json"),
    JSON.stringify({
      publisher: "fixture",
      name: "terminal",
      version: "1.0.0",
      main: "extension.cjs",
      activationEvents: ["onCommand:terminal.createFixture"],
    }),
  );
  writeFileSync(
    join(extension, "extension.cjs"),
    String.raw`
const v = require('vscode');
const terminals = [], initial = [], events = [], output = {};
const linkEvents = [];
let linkTerminal;
let linkRegistration;
class FixtureLink extends v.TerminalLink {
  #terminal;
  #line;
  constructor(start, terminal, line) {
    super(start, "fixture-link".length, "Open fixture link");
    this.#terminal = terminal;
    this.#line = line;
  }
  describe() {
    return { terminal: this.#terminal.name, owned: this.#terminal === linkTerminal, line: this.#line };
  }
}
exports.activate = context => {
  context.subscriptions.push(v.window.onDidChangeTerminalState(terminal=>events.push({name:terminal.name,interacted:terminal.state.isInteractedWith,same:terminals.includes(terminal)})));
  context.subscriptions.push(v.window.onDidWriteTerminalData(event=>output[event.terminal.name]=(output[event.terminal.name]||'')+event.data));
  context.subscriptions.push(v.commands.registerCommand('terminal.createFixture',async ()=>{
    for(const name of ['Headless fixture','Keyboard fixture']) {
      const terminal = v.window.createTerminal({name,shellPath:'/bin/sh',shellArgs:['-s'],cwd:__dirname});
      terminals.push(terminal); initial.push(terminal.state); context.subscriptions.push(terminal);
      await terminal.processId;
    }
    return terminals.map(t=>({name:t.name,state:t.state}));
  }));
  context.subscriptions.push(v.commands.registerCommand('terminal.inspectEnvironments', async () => {
    context.environmentVariableCollection.replace("HARNESS_TERMINAL_TEST_COLLECTION", "collected");
    const script = "process.stdin.once('data', () => {" +
      "const get = key => process.env[key] ?? null;" +
      "console.log('ENV:' + JSON.stringify({" +
        "provided:get('HARNESS_TERMINAL_TEST_PROVIDED')," +
        "removed:get('HARNESS_TERMINAL_TEST_REMOVED')," +
        "collected:get('HARNESS_TERMINAL_TEST_COLLECTION')," +
        "inherited:Object.keys(process.env).some(key => key.toUpperCase() === 'PATH')" +
      "})); process.stdin.pause(); });";
    const env = { HARNESS_TERMINAL_TEST_PROVIDED: "explicit value", HARNESS_TERMINAL_TEST_REMOVED: null };
    for (const options of [
      { name: "Strict environment", strictEnv: true, env },
      { name: "Empty strict environment", strictEnv: true },
      { name: "Inherited environment", env },
    ]) {
      const terminal = v.window.createTerminal({
        ...options, cwd: __dirname, shellPath: process.execPath, shellArgs: ["-e", script],
      });
      context.subscriptions.push(terminal);
      if (!(await terminal.processId)) throw new Error("Fixture terminal did not start");
      terminal.sendText("inspect");
    }
  }));
  context.subscriptions.push(v.commands.registerCommand('terminal.sendFixture',()=>terminals[0].sendText("printf '\\nHEADLESS_INPUT_OK\\n'")));
  context.subscriptions.push(v.commands.registerCommand('terminal.inspectFixture',()=>({events,output,initial,states:terminals.map(t=>t.state)})));
  context.subscriptions.push(v.commands.registerCommand('terminal.openLinkFixture',async () => {
    linkRegistration = v.window.registerTerminalLinkProvider({
      provideTerminalLinks({terminal,line}, token) {
        const start = line.indexOf("fixture-link");
        if (start >= 0 && !token.isCancellationRequested) return [new FixtureLink(start, terminal, line)];
      },
      handleTerminalLink(link) {
        linkEvents.push(link.describe());
      },
    });
    linkTerminal = v.window.createTerminal({
      name:"Extension link fixture",
      shellPath:"/bin/sh",
      shellArgs:["-c","printf '%s\\n' '🚀 fixture-link'; cat"],
      cwd:__dirname,
    });
    context.subscriptions.push(linkRegistration, linkTerminal);
    await linkTerminal.processId;
  }));
  context.subscriptions.push(v.commands.registerCommand("terminal.linkEvents", () => linkEvents));
  context.subscriptions.push(v.commands.registerCommand("terminal.disposeFixtureLinks", () => linkRegistration.dispose()));
};
`,
  );
  const config = join(root, "vite.config.ts");
  writeFileSync(
    config,
    `import base from ${JSON.stringify(resolve("apps/web/vite.config.ts"))}; export default base;`,
  );
  const vite = await createServer({
    configFile: config,
    root: resolve("apps/web"),
    cacheDir: join(root, "vite-cache"),
    server: { host: "127.0.0.1", port: 5187, strictPort: true, watch: null },
  });
  const runtime = await createBuiltinLanguageHost(root, async (session, method, args) => {
    if (!method.startsWith("terminal.")) return { handled: false };
    const handled = await page.evaluate(
      async ({ session, method, args }) =>
        (await import("/tests/vscode-terminal-state.fixture.ts")).dispatch(session, method, args),
      { session, method, args },
    );
    if (!handled) throw new Error(`Unhandled terminal call: ${method}`);
    return { handled: true, result: true };
  });
  await page.exposeFunction(
    "executeTerminalCommand",
    (session: string, command: string, args: unknown[]) =>
      runtime.host.executeCommand(session, command, ...args),
  );
  const browserErrors = await captureBrowserErrors(page);
  const inspect = () =>
    runtime.host.executeCommand<{
      events: { name: string; interacted: boolean; same: boolean }[];
      output: Record<string, string>;
      initial: { isInteractedWith: boolean }[];
      states: { isInteractedWith: boolean }[];
    }>("terminal", "terminal.inspectFixture");
  try {
    await vite.listen();
    const address = vite.httpServer!.address() as { port: number };
    const origin = `http://127.0.0.1:${address.port}`;
    const login = await page.request.post(`${origin}/api/auth/login`, {
      headers: { Origin: origin },
      data: { password: process.env.HARNESS_PASSWORD },
    });
    expect(login.ok()).toBe(true);
    await page.goto("http://127.0.0.1:5187/tests/vscode-terminal-state.fixture.html");
    await page.evaluate(async () => {
      await import("/tests/vscode-terminal-state.fixture.ts");
    });
    await runtime.host.scanExtensions(join(root, "extensions"));
    await runtime.host.startSession("terminal", [root], { storageRoot: join(root, "storage") });
    const created = await runtime.host.executeCommand("terminal", "terminal.createFixture");
    expect(created).toEqual([
      { name: "Headless fixture", state: { isInteractedWith: false, shell: "sh" } },
      { name: "Keyboard fixture", state: { isInteractedWith: false, shell: "sh" } },
    ]);
    await expect(page.locator(".xterm")).toHaveCount(0);
    await runtime.host.executeCommand("terminal", "terminal.sendFixture");
    await expect
      .poll(async () => (await inspect()).output["Headless fixture"])
      .toMatch(/\r?\nHEADLESS_INPUT_OK\r?\n/);
    expect((await inspect()).events).toEqual([
      { name: "Headless fixture", interacted: true, same: true },
    ]);
    await page.evaluate(async () =>
      (await import("/tests/vscode-terminal-state.fixture.ts")).mount("Keyboard fixture"),
    );
    const input = page.locator(".xterm-helper-textarea");
    await input.pressSequentially("printf '\\nKEYBOARD_INPUT_OK\\n'");
    await input.press("Enter");
    await expect
      .poll(async () => (await inspect()).output["Keyboard fixture"])
      .toMatch(/\r?\nKEYBOARD_INPUT_OK\r?\n/);
    const observed = await inspect();
    expect(observed.events).toEqual([
      { name: "Headless fixture", interacted: true, same: true },
      { name: "Keyboard fixture", interacted: true, same: true },
    ]);
    expect(observed.initial.map((item) => item.isInteractedWith)).toEqual([false, false]);
    expect(observed.states.map((item) => item.isInteractedWith)).toEqual([true, true]);
    await runtime.host.executeCommand("terminal", "terminal.inspectEnvironments");
    await expect.poll(async () => {
      const { output } = await inspect();
      return ["Strict environment", "Empty strict environment", "Inherited environment"].map(
        (name) => {
          const report = output[name]?.match(/ENV:(\{[^\r\n]*\})/);
          return report ? JSON.parse(report[1]!) : undefined;
        },
      );
    }).toEqual([
      { provided: "explicit value", removed: null, collected: null, inherited: false },
      { provided: null, removed: null, collected: null, inherited: false },
      { provided: "explicit value", removed: null, collected: "collected", inherited: true },
    ]);
    await page.screenshot({ path: join(root, "terminal.png") });
    writeFileSync(join(root, "observed.json"), JSON.stringify(observed, null, 2));

    await page.evaluate(async () =>
      (await import("/tests/vscode-terminal-state.fixture.ts")).unmount(),
    );
    await runtime.host.executeCommand("terminal", "terminal.openLinkFixture");
    await page.evaluate(async () =>
      (await import("/tests/vscode-terminal-state.fixture.ts")).mount("Extension link fixture"),
    );
    const screen = page.locator(".xterm-screen");
    const linkPosition = { x: 72, y: 6 };
    const linkEvents = () => runtime.host.executeCommand("terminal", "terminal.linkEvents");
    const hoverLink = async () => {
      await expect(async () => {
        await screen.hover({ position: { x: 5, y: 32 } });
        await screen.hover({ position: linkPosition });
        await expect(page.locator(".xterm")).toHaveAttribute("title", /Open fixture link/, {
          timeout: 800,
        });
      }).toPass({ timeout: 10_000 });
    };
    await hoverLink();
    await screen.click({ position: linkPosition });
    expect(await linkEvents()).toEqual([]);
    await screen.click({ position: linkPosition, modifiers: ["ControlOrMeta"] });
    await expect.poll(linkEvents).toEqual([
      { terminal: "Extension link fixture", owned: true, line: "🚀 fixture-link" },
    ]);

    await page.evaluate(async (cwd) => {
      const fixture = await import("/tests/vscode-terminal-state.fixture.ts");
      fixture.unmount();
      await fixture.mountNativeLinks(cwd);
    }, root);
    await hoverLink();
    await screen.click({ position: linkPosition, modifiers: ["ControlOrMeta"] });
    await expect.poll(linkEvents).toEqual([
      { terminal: "Extension link fixture", owned: true, line: "🚀 fixture-link" },
      { terminal: "Native link fixture", owned: false, line: "🚀 fixture-link" },
    ]);
    await runtime.host.executeCommand("terminal", "terminal.disposeFixtureLinks");
    await screen.hover({ position: { x: 5, y: 32 } });
    await screen.hover({ position: linkPosition });
    await expect(page.locator(".xterm")).not.toHaveAttribute("title");
    expect(runtime.errors).toEqual([]);
    expect(await browserErrors()).toEqual([]);
  } catch (error) {
    writeFileSync(
      join(root, "browser-errors.json"),
      JSON.stringify(await browserErrors().catch(() => []), null, 2),
    );
    throw error;
  } finally {
    await page
      .evaluate(async () => (await import("/tests/vscode-terminal-state.fixture.ts")).unmount())
      .catch(() => {});
    await runtime.dispose("terminal");
    await page
      .evaluate(async () => (await import("/tests/vscode-terminal-state.fixture.ts")).dispose())
      .catch(() => {});
    await page.goto("about:blank").catch(() => {});
    await vite.close();
      rmSync(root, { recursive: true, force: true });
}
});
