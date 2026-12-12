import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { RpcClient, type JsonAgentSessionEvent } from "@earendil-works/pi-coding-agent";
import { afterAll, beforeAll, expect, it } from "vite-plus/test";

let temp: string;
let cliPath: string;
let extension: string;
const args = ["--offline", "--approve", "--no-session", "--no-mcp", "--no-tools", "--no-context-files", "--no-skills", "--no-prompt-templates"];

beforeAll(() => {
  const artifacts = join(process.cwd(), "temp", "artifacts");
  mkdirSync(artifacts, { recursive: true });
  temp = mkdtempSync(join(artifacts, "pi-rpc-command-routing-"));
  const build = join(temp, "dist");
  cliPath = join(build, "cli.js");
  extension = join(temp, "probe.ts");
  symlinkSync(fileURLToPath(new URL("../node_modules", import.meta.url)), join(temp, "node_modules"), "junction");
  writeFileSync(extension, `
    import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
    import { existsSync } from "node:fs";
    import { join } from "node:path";
    import { setTimeout } from "node:timers/promises";
    export default function(pi) {
      pi.registerCommand("ping", { handler: async (args, ctx) => ctx.ui.notify("PING:" + args) });
      pi.registerCommand("boom", { handler: async () => { throw new Error("RPC-COMMAND-BOOM"); } });
      pi.registerProvider("rpc-probe", {
        api: "rpc-probe", baseUrl: "http://127.0.0.1:1", apiKey: "fixture-only",
        models: [{ id: "probe", name: "Probe", reasoning: false, input: ["text"],
          contextWindow: 100000, maxTokens: 1000,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }],
        streamSimple(model) {
          const stream = createAssistantMessageEventStream();
          void (async () => {
            while (!existsSync(join(process.cwd(), "release"))) await setTimeout(10);
            const message = { role: "assistant", provider: model.provider, model: model.id,
              api: model.api, timestamp: Date.now(), content: [{ type: "text", text: "OK" }],
              stopReason: "stop", usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0,
                totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
            stream.push({ type: "done", reason: "stop", message }); stream.end();
          })();
          return stream;
        },
      });
    }
  `);
  execFileSync("pnpm", ["--filter", "@harness/pi-coding-agent-cli", "build", "--outDir", build]);
}, 60_000);

afterAll(() => rmSync(temp, { recursive: true, force: true }));

function fixture(extraArgs: string[] = []) {
  const cwd = mkdtempSync(join(temp, "case-"));
  const env = { ...process.env, PI_CODING_AGENT_DIR: join(cwd, "agent"), PI_OFFLINE: "1" };
  const launchArgs = [...args, "-e", extension, "--model", "rpc-probe/probe", ...extraArgs];
  const client = new RpcClient({ cliPath, cwd, env, args: launchArgs });
  return { cwd, env, launchArgs, client };
}

it("executes RPC extension commands immediately during a model run with either prompt streaming behavior", { timeout: 20_000 }, async () => {
  const { client, cwd } = fixture();
  const events: JsonAgentSessionEvent[] = [];
  client.onEvent((event) => events.push(event));
  try {
    await client.start();
    expect(await client.prompt("SLOW")).toBe("started");
    expect((await client.getState()).isStreaming).toBe(true);
    for (const behavior of [undefined, "steer", "followUp"] as const) {
      expect(await client.prompt(`/ping ${behavior ?? "direct"}`, undefined, behavior)).toBe("handled");
      expect((await client.getState()).isStreaming).toBe(true);
      expect(events).toContainEqual(expect.objectContaining({
        type: "extension_ui_request", method: "notify", message: `PING:${behavior ?? "direct"}`,
      }));
    }
    expect(await client.clearQueue()).toEqual({ steering: [], followUp: [] });
    const idle = client.waitForIdle(10_000);
    writeFileSync(join(cwd, "release"), "");
    await idle;
    expect(await client.getLastAssistantText()).toBe("OK");
  } finally {
    writeFileSync(join(cwd, "release"), "");
    await client.stop();
  }
});

it("reports extension command failures as extension_error while RPC prompt remains handled", { timeout: 20_000 }, async () => {
  const { client } = fixture();
  const events: JsonAgentSessionEvent[] = [];
  client.onEvent((event) => events.push(event));
  try {
    await client.start();
    expect(await client.prompt("/boom")).toBe("handled");
    expect(events).toContainEqual(expect.objectContaining({
      type: "extension_error", extensionPath: "command:boom", event: "command", error: "RPC-COMMAND-BOOM",
    }));
    expect((await client.getState()).isStreaming).toBe(false);
  } finally {
    await client.stop();
  }
});

it("rejects registered commands from explicit RPC steering and follow-up queues", { timeout: 20_000 }, async () => {
  const { client } = fixture();
  try {
    await client.start();
    await expect(client.steer("/ping STEER")).rejects.toThrow('Extension command "/ping" cannot be queued');
    await expect(client.followUp("/ping FOLLOW")).rejects.toThrow('Extension command "/ping" cannot be queued');
    expect(await client.clearQueue()).toEqual({ steering: [], followUp: [] });
    expect(await client.steer("ordinary steering")).toBe("queued");
    expect(await client.followUp("ordinary follow-up")).toBe("queued");
    expect(await client.clearQueue()).toEqual({ steering: ["ordinary steering"], followUp: ["ordinary follow-up"] });
  } finally {
    await client.stop();
  }
});

it("writes startup model diagnostics to stderr in RPC and print modes", { timeout: 20_000 }, async () => {
  const { client, cwd, env, launchArgs } = fixture(["--thinking", "invalid-level"]);
  const warning = 'Warning: Invalid thinking level "invalid-level"';
  try {
    await client.start();
    expect((await client.getState()).thinkingLevel).toBe("off");
    expect(client.getStderr()).toContain(warning);
  } finally {
    await client.stop();
  }
  const printed = spawnSync(process.execPath, [cliPath, ...launchArgs, "--print", "/ping PRINT"], {
    cwd, env, encoding: "utf8", timeout: 15_000,
  });
  expect(printed.status).toBe(0);
  expect(printed.stderr).toContain(warning);
  expect(printed.stdout).not.toContain(warning);
});
