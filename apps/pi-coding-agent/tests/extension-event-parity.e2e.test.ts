import { execFileSync } from "node:child_process";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { RpcClient } from "@earendil-works/pi-coding-agent";
import { expect, it } from "vite-plus/test";

interface RecordLine {
  kind: string;
  mode?: string;
  toolName?: string;
  reason?: string;
  previousSessionFile?: string;
  targetSessionFile?: string;
  idle?: boolean;
  delta?: string;
}

async function withFixture(verify: (client: RpcClient, records: () => RecordLine[]) => Promise<void>, startOnly = false) {
  const artifacts = join(process.cwd(), "temp", "artifacts");
  mkdirSync(artifacts, { recursive: true });
  const temp = mkdtempSync(join(artifacts, "pi-extension-events-"));
  const agentDir = join(temp, "agent");
  const extension = join(temp, "extension.ts");
  const log = join(temp, "events.jsonl");
  let client: RpcClient | undefined;
  try {
    mkdirSync(agentDir);
    symlinkSync(fileURLToPath(new URL("../node_modules", import.meta.url)), join(temp, "node_modules"), "junction");
    writeFileSync(log, "");
    writeFileSync(join(agentDir, "settings.json"), JSON.stringify({
      compaction: { enabled: false, keepRecentTokens: 1 }, retry: { enabled: false }, cacheWarming: "off",
    }));
    writeFileSync(extension, `
      import { appendFileSync } from "node:fs";
      import { setTimeout as delay } from "node:timers/promises";
      import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
      const record = event => appendFileSync(${JSON.stringify(log)}, JSON.stringify(event) + "\\n");
      export default function(pi) {
        let mode;
        for (const kind of ["session_start", "session_shutdown"])
          pi.on(kind, event => record({ ...event, kind }));
        pi.on("session_before_compact", (_event, ctx) => {
          record({ kind: "compact", idle: ctx.isIdle() });
          return { cancel: true };
        });
        pi.registerCommand("compact-probe", { async handler(_args, ctx) {
          await new Promise(resolve => ctx.compact({ onComplete: resolve, onError: resolve }));
        } });
        pi.registerCommand("reload-probe", { handler(_args, ctx) { return ctx.reload(); } });
        pi.on("tool_call", event => {
          record({ kind: "tool_call", mode, toolName: event.toolName });
          if (mode === "throw") throw new Error("HOOK-THREW");
          if (mode === "block") return { block: true, reason: "BLOCKED", terminate: true };
        });
        if (${startOnly}) pi.on("message_start", async event => {
          if (event.message.role === "assistant") {
            await delay(50);
            record({ kind: "start_hook_done" });
          }
        });
        else pi.on("message_update", async event => {
          if (mode === "ordered" && event.assistantMessageEvent.type === "text_delta") {
            await delay(50);
            record({ kind: "hook_done" });
          }
        });
        pi.on("message_end", event => {
          if (event.message.role === "assistant" && ["error", "aborted", "length"].includes(mode))
            return { message: { ...event.message, content: [{ type: "text", text: "EDITED-" + mode }] } };
          if (event.message.role === "toolResult")
            return { message: { ...event.message, content: [{ type: "text", text: "EDITED-TOOL" }] } };
        });
        pi.registerTool({ name: "probe", label: "Probe", description: "Probe",
          parameters: { type: "object", properties: { value: { type: "string" } }, required: ["value"] },
          execute(_id, args) {
            record({ kind: "execute", mode });
            return { content: [{ type: "text", text: "RESULT" }], details: {}, terminate: args.value === "terminate" };
          },
        });
        pi.registerProvider("event-fixture", {
          api: "event-fixture", baseUrl: "http://127.0.0.1:1", apiKey: "fixture",
          models: [{ id: "fixture", name: "Fixture", input: ["text"], reasoning: false,
            contextWindow: 20000, maxTokens: 1000, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }],
          streamSimple(model, context) {
            const last = context.messages.at(-1);
            const user = context.messages.findLast(message => message.role === "user");
            mode = typeof user.content === "string" ? user.content : user.content[0].text;
            record({ kind: "request", mode });
            const tools = ["invalid", "unknown", "throw", "block", "terminate", "mixed"].includes(mode) && last.role !== "toolResult";
            const stopReason = tools ? "toolUse" : ["error", "aborted", "length"].includes(mode) ? mode : "stop";
            const content = tools ? [{ type: "toolCall", id: mode + "-call", name: mode === "unknown" ? "unknown_probe" : "probe",
              arguments: mode === "invalid" ? {} : { value: "terminate" } }]
              : [{ type: "text", text: "RAW-" + mode }];
            if (mode === "mixed" && tools) content.push({ type: "toolCall", id: "mixed-second", name: "probe", arguments: { value: "continue" } });
            const message = { role: "assistant", api: model.api, provider: model.provider, model: model.id,
              stopReason, content, timestamp: Date.now(), errorMessage: stopReason === "error" ? "FATAL-FIXTURE" : undefined,
              usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2,
                cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
            const stream = createAssistantMessageEventStream();
            stream.push({ type: "start", partial: message });
            if (mode === "ordered") {
              for (const delta of ["PART", "IAL"])
                stream.push({ type: "text_delta", contentIndex: 0, delta, partial: message });
              message.content = [{ type: "text", text: "PARTIAL" }];
            }
            stream.push(stopReason === "error" || stopReason === "aborted"
              ? { type: "error", reason: stopReason, error: message }
              : { type: "done", reason: stopReason, message });
            stream.end();
            return stream;
          },
        });
      }
    `);
    let cliPath = process.env.HARNESS_PI_TEST_CLI;
    if (!cliPath) {
      const build = join(temp, "dist");
      execFileSync("pnpm", ["--filter", "@harness/pi-coding-agent-cli", "build", "--outDir", build]);
      cliPath = join(build, "cli.js");
    }
    client = new RpcClient({
      cliPath, cwd: temp, env: { ...process.env, PI_CODING_AGENT_DIR: agentDir, PI_OFFLINE: "1" },
      args: ["--offline", "--approve", "--no-mcp", "--no-context-files", "--no-skills", "--session-dir", join(temp, "sessions"), "-e", extension, "--model", "event-fixture/fixture"],
    });
    client.onEvent(event => {
      if (event.type === "message_start" && event.message.role === "assistant")
        appendFileSync(log, JSON.stringify({ kind: "public_start" }) + "\n");
      if (event.type === "message_update" && event.assistantMessageEvent.type === "text_delta")
        appendFileSync(log, JSON.stringify({ kind: "public_update", delta: event.assistantMessageEvent.delta }) + "\n");
    });
    await client.start();
    await verify(client, () => readFileSync(log, "utf8").trim().split("\n").map(line => JSON.parse(line)));
  } finally {
    await client?.stop();
    rmSync(temp, { recursive: true, force: true });
  }
}

it("applies failed message replacements and completes extension hooks before public stream events", { timeout: 60_000 }, async () => {
  await withFixture(async (client, records) => {
    for (const mode of ["error", "aborted", "length"]) {
      const events = await client.promptAndWait(mode);
      expect(events).toContainEqual(expect.objectContaining({ type: "message_end", message: expect.objectContaining({
        role: "assistant", content: [{ type: "text", text: `EDITED-${mode}` }],
      }) }));
      expect((await client.getEntries()).entries).toContainEqual(expect.objectContaining({ message: expect.objectContaining({
        role: "assistant", content: [{ type: "text", text: `EDITED-${mode}` }],
      }) }));
    }
    await client.promptAndWait("ordered");
    const order = records().map(record => record.kind);
    expect(order.indexOf("hook_done")).toBeLessThan(order.indexOf("public_update"));
  });
});

it("keeps unhandled updates behind an asynchronous message_start hook", { timeout: 60_000 }, async () => {
  await withFixture(async (client, records) => {
    await client.promptAndWait("ordered");
    const order = records().map(record => record.kind);
    expect(order.indexOf("start_hook_done")).toBeLessThan(order.indexOf("public_start"));
    expect(order.indexOf("public_start")).toBeLessThan(order.indexOf("public_update"));
    expect(records().filter(record => record.kind === "public_update").map(record => record.delta)).toEqual(["PART", "IAL"]);
  }, true);
});

it("screens invalid tool hooks and completes failed and terminating tool lifecycles", { timeout: 60_000 }, async () => {
  await withFixture(async (client, records) => {
    for (const mode of ["invalid", "unknown", "throw", "block", "terminate", "mixed"]) {
      const events = await client.promptAndWait(mode);
      const calls = records().filter(record => record.mode === mode && record.kind === "tool_call");
      expect(calls).toHaveLength(["invalid", "unknown"].includes(mode) ? 0 : mode === "mixed" ? 2 : 1);
      expect(events.filter(event => event.type === "tool_execution_end")).toHaveLength(mode === "mixed" ? 2 : 1);
      if (mode === "throw") expect(events).toContainEqual(expect.objectContaining({
        type: "tool_execution_end", isError: true, result: expect.objectContaining({ content: [{ type: "text", text: "HOOK-THREW" }] }),
      }));
      expect(records().filter(record => record.kind === "request" && record.mode === mode)).toHaveLength(["block", "terminate"].includes(mode) ? 1 : 2);
      expect(events).toContainEqual(expect.objectContaining({ type: "agent_settled", aborted: false }));
    }
  });
});

it("reports replacement references and treats manual compaction as busy", { timeout: 60_000 }, async () => {
  await withFixture(async (client, records) => {
    await client.promptAndWait("warm-one");
    const previous = (await client.getState()).sessionFile;
    await client.newSession();
    const next = (await client.getState()).sessionFile;
    expect(next).not.toBe(previous);
    expect(records()).toContainEqual(expect.objectContaining({ kind: "session_shutdown", reason: "new", targetSessionFile: next }));
    expect(records()).toContainEqual(expect.objectContaining({ kind: "session_start", reason: "new", previousSessionFile: previous }));
    await client.prompt("/reload-probe");
    expect(records().find(record => record.kind === "session_start" && record.reason === "reload")?.previousSessionFile).toBeUndefined();
    await client.promptAndWait("warm-two");
    await client.promptAndWait("warm-three");
    await client.prompt("/compact-probe");
    expect(records()).toContainEqual({ kind: "compact", idle: false });
  });
});
