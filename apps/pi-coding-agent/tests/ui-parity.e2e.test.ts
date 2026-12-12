import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { stripVTControlCharacters } from "node:util";
import { RpcClient, type JsonAgentSessionEvent } from "@earendil-works/pi-coding-agent";
import { afterAll, beforeAll, expect, it } from "vite-plus/test";

interface PtyProcess {
  write(data: string): void;
  kill(signal?: string): void;
  onData(listener: (data: string) => void): void;
  onExit(listener: (event: { exitCode: number }) => void): void;
}

const pty = createRequire(new URL("../../../packages/terminal/package.json", import.meta.url))("node-pty") as {
  spawn(command: string, args: string[], options: {
    name: string; cols: number; rows: number; cwd: string; env: NodeJS.ProcessEnv;
  }): PtyProcess;
};
let temp: string;
let cli: string;
let extension: string;

beforeAll(() => {
  const artifacts = join(process.cwd(), "temp", "artifacts");
  mkdirSync(artifacts, { recursive: true });
  temp = mkdtempSync(join(artifacts, "pi-ui-parity-"));
  symlinkSync(fileURLToPath(new URL("../node_modules", import.meta.url)), join(temp, "node_modules"), "junction");
  cli = process.env.HARNESS_PI_TEST_CLI ?? join(temp, "dist", "cli.js");
  if (!process.env.HARNESS_PI_TEST_CLI) {
    execFileSync("pnpm", ["--filter", "@harness/pi-coding-agent-cli", "build", "--outDir", join(temp, "dist")]);
  }
  extension = join(temp, "ui.ts");
  writeFileSync(extension, `
    import { writeFileSync } from "node:fs";
    import { join } from "node:path";
    import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
    import { Text } from "@earendil-works/pi-tui";
    export default function(pi) {
      const cost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
      pi.registerProvider("ui-parity", {
        baseUrl: "http://127.0.0.1:1", api: "ui-parity", apiKey: "fixture-only",
        models: [{ id: "mock", name: "Mock", reasoning: false, input: ["text"],
          cost, contextWindow: 20000, maxTokens: 1000 }],
        streamSimple(model, context, options) {
          const stream = createAssistantMessageEventStream();
          const message = { role: "assistant", api: model.api, provider: model.provider,
            model: model.id, timestamp: Date.now(), content: [], stopReason: "stop",
            usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0,
              totalTokens: 2, cost: { ...cost, total: 0 } } };
          stream.push({ type: "start", partial: message });
          if (JSON.stringify(context.messages.at(-1)).includes("HOLD")) {
            options.signal.addEventListener("abort", () => {
              stream.push({ type: "error", reason: "aborted",
                error: { ...message, stopReason: "aborted", errorMessage: "fixture abort" } });
              stream.end();
            }, { once: true });
          } else {
            message.content.push({ type: "text", text: "UI-DONE" });
            stream.push({ type: "done", reason: "stop", message });
            stream.end();
          }
          return stream;
        },
      });
      pi.registerVirtualModel({ provider: "ui-virtual", id: "auto", name: "Auto",
        route() { return { model: { provider: "ui-parity", id: "mock" }, thinkingLevel: "off" }; } });
      pi.on("session_start", (_event, ctx) => {
        ctx.ui.setStatus("fixture", "UI-READY");
        ctx.ui.onTerminalInput(data => {
          if (data !== "\\x1d") return;
          ctx.abort();
          return { consume: true };
        });
      });
      pi.on("agent_settled", (_event, ctx) => {
        writeFileSync(join(process.cwd(), "settled.json"), JSON.stringify({
          editor: ctx.ui.getEditorText(), pending: ctx.hasPendingMessages(),
        }));
      });
      pi.registerMessageRenderer("date-detail", message => new Text(
        message.details.at instanceof Date ? "DATE:2026" : "TYPE:" + typeof message.details.at, 0, 0));
      pi.registerCommand("date-detail", { handler() {
        pi.sendMessage({ customType: "date-detail", content: "fallback", display: true,
          details: { at: new Date("2026-01-02T00:00:00Z") } });
      } });
      pi.registerCommand("theme-probe", { handler(_args, ctx) {
        ctx.ui.notify(ctx.ui.theme.fg("accent", "THEME-OK"));
      } });
    }
  `);
}, 60_000);

afterAll(() => rmSync(temp, { recursive: true, force: true }));

function fixture(model = "ui-parity/mock") {
  const cwd = mkdtempSync(join(temp, "case-"));
  const agentDir = join(cwd, "agent");
  mkdirSync(agentDir);
  writeFileSync(join(agentDir, "settings.json"), JSON.stringify({
    cacheWarming: "off", compaction: { enabled: false }, retry: { enabled: false },
  }));
  return {
    cwd,
    env: { ...process.env, PI_OFFLINE: "1", PI_CODING_AGENT_DIR: agentDir },
    args: ["--offline", "--approve", "--no-mcp", "--no-tools", "--no-context-files", "--no-skills",
      "--no-prompt-templates", "--model", model, "-e", extension],
  };
}

function terminal(options = fixture(), extraArgs: string[] = ["--no-session"]) {
  const child = pty.spawn(process.execPath, [cli, ...options.args, "--tui-mode", "regular", ...extraArgs], {
    name: "xterm-256color", cols: 160, rows: 40, cwd: options.cwd, env: options.env,
  });
  let output = "";
  let closed = false;
  const exited = Promise.withResolvers<number>();
  child.onData(data => { output += stripVTControlCharacters(data); });
  child.onExit(({ exitCode }) => { closed = true; exited.resolve(exitCode); });
  return { ...options, child, output: () => output, exited: exited.promise,
    stop() { if (!closed) child.kill(); } };
}

async function waitForText(run: ReturnType<typeof terminal>, text: string) {
  await expect.poll(run.output, { timeout: 10_000 }).toContain(text);
}

it("PI-045 shows the routed physical model and thinking level in the virtual model footer", { timeout: 20_000 }, async () => {
  const run = terminal(fixture("ui-virtual/auto"));
  try {
    await waitForText(run, "UI-READY");
    run.child.write("route\r");
    await waitForText(run, "UI-DONE");
    await waitForText(run, "auto → mock • off");
  } finally {
    run.stop();
    await run.exited;
  }
});

it("PI-048 omits the resume hint for a session never registered in the catalog", { timeout: 20_000 }, async () => {
  const run = terminal(fixture(), []);
  try {
    await waitForText(run, "UI-READY");
    run.child.write("\x04");
    expect(await run.exited).toBe(0);
    expect(run.output()).not.toContain("To resume this session:");
  } finally {
    run.stop();
  }
});

it("PI-047 and PI-048 print one executable Harness resume command for a saved conversation", { timeout: 20_000 }, async () => {
  const options = fixture();
  const run = terminal(options, []);
  let client: RpcClient | undefined;
  try {
    await waitForText(run, "UI-READY");
    run.child.write("saved conversation\r");
    await waitForText(run, "UI-DONE");
    await expect.poll(() => existsSync(join(options.cwd, "settled.json")), { timeout: 10_000 }).toBe(true);
    run.child.write("\x04");
    expect(await run.exited).toBe(0);
    expect(run.output().match(/To resume this session:/g)).toHaveLength(1);
    expect(run.output()).toMatch(/\nharness-pi --session(?:-dir)? /);
    const sessionId = /--session ([a-f\d-]+)/.exec(run.output())?.[1];
    expect(sessionId).toBeTruthy();
    client = new RpcClient({ cliPath: cli, ...options, args: [...options.args, "--session", sessionId!] });
    await client.start();
    expect(await client.getLastAssistantText()).toBe("UI-DONE");
  } finally {
    run.stop();
    await client?.stop();
  }
});

it("PI-047 preserves signal shutdown without printing a resume command", { timeout: 20_000 }, async () => {
  const run = terminal(fixture(), []);
  try {
    await waitForText(run, "UI-READY");
    run.child.write("saved before signal\r");
    await waitForText(run, "UI-DONE");
    await expect.poll(() => existsSync(join(run.cwd, "settled.json")), { timeout: 10_000 }).toBe(true);
    run.child.kill("SIGTERM");
    expect(await run.exited).toBe(0);
    expect(run.output()).not.toContain("To resume this session:");
  } finally {
    run.stop();
  }
});

it("PI-087 restores queued follow-up text and the current draft when an extension aborts", { timeout: 20_000 }, async () => {
  const run = terminal();
  try {
    await waitForText(run, "UI-READY");
    run.child.write("HOLD\r");
    await waitForText(run, "Working");
    run.child.write("queued text\x1b\r");
    await waitForText(run, "Follow-up: queued text");
    run.child.write("draft text\x1d");
    const result = join(run.cwd, "settled.json");
    await expect.poll(() => existsSync(result), { timeout: 10_000 }).toBe(true);
    expect(JSON.parse(readFileSync(result, "utf8"))).toEqual({
      editor: "queued text\n\ndraft text", pending: false,
    });
  } finally {
    run.stop();
    await run.exited;
  }
});

it("PI-088 keeps custom message details types through the first renderer invocation", { timeout: 20_000 }, async () => {
  const run = terminal();
  try {
    await waitForText(run, "UI-READY");
    run.child.write("/date-detail\r");
    await waitForText(run, "DATE:2026");
    expect(run.output()).not.toContain("TYPE:string");
  } finally {
    run.stop();
    await run.exited;
  }
});

it("PI-098 initializes the theme exposed to RPC extension commands", { timeout: 20_000 }, async () => {
  const options = fixture();
  const events: JsonAgentSessionEvent[] = [];
  const client = new RpcClient({ cliPath: cli, ...options, args: [...options.args, "--no-session"] });
  client.onEvent(event => events.push(event));
  try {
    await client.start();
    expect(await client.prompt("/theme-probe")).toBe("handled");
    expect(events).toContainEqual(expect.objectContaining({
      type: "extension_ui_request", method: "notify", message: expect.stringContaining("THEME-OK"),
    }));
    expect(events.some(event => event.type === "extension_error")).toBe(false);
  } finally {
    await client.stop();
  }
});
