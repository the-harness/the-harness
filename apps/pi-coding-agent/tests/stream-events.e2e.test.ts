import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { RpcClient } from "@earendil-works/pi-coding-agent";
import { AssistantMessage, BlockChunk, mergeStreamChunk } from "@harness/llm";
import { SqliteService } from "@harness/sqlite";
import { deserializeValue, serializeValue } from "@harness/variants";
import { expect, it, vi } from "vite-plus/test";
import { createSession, createSessionRoot, type CliSession, type SessionOptions } from "../src/session.ts";
import { createSessionCatalog } from "../src/session-catalog.ts";

function fixture(startOnly = false) {
  const artifacts = join(process.cwd(), "temp", "artifacts");
  mkdirSync(artifacts, { recursive: true });
  const temp = mkdtempSync(join(artifacts, "pi-stream-events-"));
  const agentDir = join(temp, "agent");
  const extension = join(temp, "provider.ts");
  const release = join(temp, "release");
  const log = join(temp, "events.jsonl");
  mkdirSync(agentDir);
  symlinkSync(fileURLToPath(new URL("../node_modules", import.meta.url)), join(temp, "node_modules"), "junction");
  writeFileSync(join(agentDir, "settings.json"), JSON.stringify({
    retry: { enabled: false }, compaction: { enabled: false }, cacheWarming: "off",
  }));
  writeFileSync(extension, `
    import { appendFileSync, existsSync } from "node:fs";
    import { setTimeout as delay } from "node:timers/promises";
    import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
    export default function(pi) {
      const cost = { input: 1, output: 0, cacheRead: 0.1, cacheWrite: 0 };
      if (${startOnly}) pi.on("message_start", async event => {
        if (event.message.role === "assistant") await delay(80);
      });
      else pi.on("message_update", ({ assistantMessageEvent: event }) => {
        if (["text_delta", "thinking_delta", "toolcall_delta"].includes(event.type))
          appendFileSync(${JSON.stringify(log)}, JSON.stringify({ type: event.type, content: event.partial.content }) + "\\n");
      });
      pi.registerProvider("stream-events", {
        baseUrl: "http://127.0.0.1:1", api: "stream-events", apiKey: "fixture",
        models: [{ id: "fixture", name: "Fixture", input: ["text"], reasoning: false,
          cost, contextWindow: 200_000, maxTokens: 1_000 }],
        streamSimple(model, context) {
          const stream = createAssistantMessageEventStream();
          const last = context.messages.at(-1);
          const prompt = JSON.stringify(last);
          const tokens = prompt.includes("cache-second") ? 60_000 : 30_000;
          const cacheRead = prompt.includes("cache-first") ? 30_000 : 0;
          const input = tokens - cacheRead;
          const message = { role: "assistant", api: model.api, provider: model.provider,
            model: model.id, timestamp: Date.now(), stopReason: "pending", content: [],
            usage: { input, output: 1, cacheRead, cacheWrite: 0, totalTokens: tokens + 1,
              cost: { input: input / 1_000_000, output: 0, cacheRead: cacheRead / 10_000_000, cacheWrite: 0, total: input / 1_000_000 } },
            diagnostics: [{ type: "anthropic_input_transformations", details: {
              transformations: [{ type: "thinking_dropped", reason: "fixture" }],
            } }] };
          void (async () => {
            stream.push({ type: "start", partial: message });
            if (prompt.includes("blocks")) {
              while (!existsSync(${JSON.stringify(release)})) await delay(10);
              for (const [type, text] of [["thinking", "First"], ["thinking", "Second"], ["text", "Alpha"], ["text", "Beta"]]) {
                const contentIndex = message.content.length;
                const block = type === "text" ? { type, text: "" } : { type, thinking: "" };
                message.content.push(block);
                stream.push({ type: type + "_start", contentIndex, partial: message });
                block[type === "text" ? "text" : "thinking"] = text;
                stream.push({ type: type + "_delta", contentIndex, delta: text, partial: message });
                await delay(10);
                stream.push({ type: type + "_end", contentIndex, content: text, partial: message });
              }
            } else if (prompt.includes("run-tool") && last.role !== "toolResult") {
              const tool = { type: "toolCall", id: "duration-probe", name: "bash", arguments: {} };
              message.content.push(tool);
              stream.push({ type: "toolcall_start", contentIndex: 0, partial: message });
              for (const delta of ['{"command":"sleep', ' 0.08; printf STREAM-TOOL', '"}']) {
                stream.push({ type: "toolcall_delta", contentIndex: 0, delta, partial: message });
              }
              tool.arguments = { command: "sleep 0.08; printf STREAM-TOOL" };
              stream.push({ type: "toolcall_end", contentIndex: 0, toolCall: tool, partial: message });
              message.stopReason = "toolUse";
            } else if (prompt.includes("cache-")) {
              message.content.push({ type: "text", text: "" }, { type: "text", text: "" });
              stream.push({ type: "text_start", contentIndex: 1, partial: message });
              for (const delta of ["fin", "ished"]) {
                message.content[1].text += delta;
                stream.push({ type: "text_delta", contentIndex: 1, delta, partial: message });
              }
              stream.push({ type: "text_end", contentIndex: 1, content: "finished", partial: message });
            } else {
              message.content.push({ type: "text", text: "finished" });
            }
            if (message.stopReason === "pending") message.stopReason = "stop";
            stream.push({ type: "done", reason: message.stopReason, message });
            stream.end();
          })();
          return stream;
        },
      });
    }
  `);
  const options: SessionOptions = {
    cwd: temp, database: ":memory:", provider: "stream-events", model: "fixture", apiKey: "fixture",
    extensions: { agentDir, mode: "rpc", paths: [extension], noMcp: true, noSkills: true, noContextFiles: true },
  };
  return { temp, agentDir, extension, release, log, options };
}

it("publishes assistant starts before tokens and preserves stream blocks, tool previews, diagnostics and resumed duration", { timeout: 60_000 }, async () => {
  const { temp, agentDir, extension, release, log } = fixture();
  const clients: RpcClient[] = [];
  try {
    const build = join(temp, "dist");
    let cliPath = process.env.HARNESS_PI_TEST_CLI;
    if (!cliPath) {
      execFileSync("pnpm", ["--filter", "@harness/pi-coding-agent-cli", "build", "--outDir", build]);
      cliPath = join(build, "cli.js");
    }
    const options = {
      cliPath, cwd: temp,
      env: { ...process.env, PI_CODING_AGENT_DIR: agentDir, PI_OFFLINE: "1" },
      args: ["--offline", "--approve", "--no-mcp", "--no-context-files", "--no-skills", "--session-dir", join(temp, "sessions"), "-e", extension, "--model", "stream-events/fixture"],
    };
    const client = new RpcClient(options);
    clients.push(client);
    await client.start();
    const started = Promise.withResolvers<void>();
    client.onEvent((event) => {
      if (event.type === "message_start" && event.message.role === "assistant") started.resolve();
    });
    const idle = client.waitForIdle(15_000);
    expect(await client.prompt("blocks")).toBe("started");
    await Promise.race([started.promise, delay(5_000).then(() => { throw new Error("assistant start waited for a token"); })]);
    expect(existsSync(release)).toBe(false);
    writeFileSync(release, "");
    await idle;
    const updates = () => readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line));
    expect(updates().at(-1).content).toEqual([
      { type: "thinking", thinking: "First" }, { type: "thinking", thinking: "Second" },
      { type: "text", text: "Alpha" }, { type: "text", text: "Beta" },
    ]);
    await client.promptAndWait("run-tool");
    expect(updates().filter((event) => event.type === "toolcall_delta").map((event) => event.content)).toContainEqual([expect.objectContaining({
      type: "toolCall", arguments: { command: "sleep 0.08; printf STREAM-TOOL" },
    })]);
    const entries = (await client.getEntries()).entries;
    const tool = entries.find((entry) => entry.type === "message" && entry.message.role === "toolResult");
    expect(tool).toMatchObject({ message: { content: [{ type: "text", text: "STREAM-TOOL" }] } });
    if (tool?.type !== "message" || tool.message.role !== "toolResult") throw new Error("tool result missing");
    expect(tool.message.durationMs).toBeGreaterThanOrEqual(50);
    const diagnostics = [{ type: "anthropic_input_transformations", details: {
      transformations: [{ type: "thinking_dropped", reason: "fixture" }],
    } }];
    expect(entries).toContainEqual(expect.objectContaining({ message: expect.objectContaining({ role: "assistant", diagnostics }) }));
    await client.stop();
    const resumed = new RpcClient({ ...options, args: [...options.args, "--continue"] });
    clients.push(resumed);
    await resumed.start();
    const restored = (await resumed.getEntries()).entries;
    expect(restored).toContainEqual(tool);
    expect(restored).toContainEqual(expect.objectContaining({ message: expect.objectContaining({ role: "assistant", diagnostics }) }));
  } finally {
    writeFileSync(release, "");
    await Promise.allSettled(clients.map((client) => client.stop()));
    rmSync(temp, { recursive: true, force: true });
  }
});

it("compares cache misses against the previous completed request during message_end", { timeout: 30_000 }, async () => {
  const { temp, options } = fixture();
  vi.stubEnv("PI_OFFLINE", "1");
  const root = await createSessionRoot(options);
  const sqlite = root.get(SqliteService);
  let session: CliSession | undefined;
  try {
    const catalog = createSessionCatalog(root, ":memory:");
    session = await createSession(root, catalog, options, () => undefined);
    const sdk = import.meta.resolve("@earendil-works/pi-coding-agent");
    const { detectCacheMiss } = await import(new URL("core/cache-stats.js", sdk).href);
    const misses: number[] = [];
    session.events.subscribe((event) => {
      if (event.type !== "message_end" || event.message.role !== "assistant") return;
      const miss = detectCacheMiss(session!.transcript.getBranch(), event.message, session!.extensions.modelRuntime);
      if (miss) misses.push(miss.missedTokens);
    });
    let draft: AssistantMessage | undefined;
    expect(await session.prompt("cache-first", [], (chunk) => {
      if (!(chunk instanceof BlockChunk)) return;
      const merged = mergeStreamChunk(draft, chunk);
      const restored = deserializeValue(serializeValue(merged));
      if (!(restored instanceof AssistantMessage)) throw new Error("draft missing");
      draft = restored;
    })).toBe("finished");
    expect(draft?.content.filter(Boolean)).toHaveLength(1);
    expect(draft?.content[1]).toMatchObject({ text: "finished" });
    expect(await session.prompt("cache-second")).toBe("finished");
    expect(misses).toEqual([30_000]);
  } finally {
    await session?.dispose();
    root.dispose();
    await sqlite.close();
    vi.unstubAllEnvs();
    rmSync(temp, { recursive: true, force: true });
  }
});

it("preserves queued public partials behind a message_start-only extension", { timeout: 30_000 }, async () => {
  const { temp, release, options } = fixture(true);
  vi.stubEnv("PI_OFFLINE", "1");
  const root = await createSessionRoot(options);
  const sqlite = root.get(SqliteService);
  let session: CliSession | undefined;
  try {
    session = await createSession(root, createSessionCatalog(root, ":memory:"), options, () => undefined);
    await session.bindExtensions({});
    const order: string[] = [];
    const partials: unknown[] = [];
    session.events.subscribe(event => {
      if (event.type === "message_start" && event.message.role === "assistant") order.push("start");
      if (event.type === "message_update" && ["thinking_delta", "text_delta"].includes(event.assistantMessageEvent.type)) {
        order.push("delta");
        partials.push(event.message.content);
      }
    });
    writeFileSync(release, "");
    await session.prompt("blocks");
    expect(order).toEqual(["start", "delta", "delta", "delta", "delta"]);
    expect(partials[0]).toEqual([{ type: "thinking", thinking: "First" }]);
    expect(partials[1]).toEqual([{ type: "thinking", thinking: "First" }, { type: "thinking", thinking: "Second" }]);
    expect(partials[2]).toEqual([
      { type: "thinking", thinking: "First" }, { type: "thinking", thinking: "Second" }, { type: "text", text: "Alpha" },
    ]);
  } finally {
    await session?.dispose();
    root.dispose();
    await sqlite.close();
    vi.unstubAllEnvs();
    rmSync(temp, { recursive: true, force: true });
  }
});
