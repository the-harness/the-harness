import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { RpcClient } from "@earendil-works/pi-coding-agent";
import { expect, it } from "vite-plus/test";

interface RecordedRequest {
  readonly summary: boolean;
  readonly options: { readonly reasoning?: string };
  readonly context: { readonly messages: unknown[] };
}

async function withFixture(
  scenario: string,
  verify: (client: RpcClient, requests: () => RecordedRequest[], events: unknown[], release: () => void) => Promise<void>,
) {
  const artifacts = join(process.cwd(), "temp", "artifacts");
  mkdirSync(artifacts, { recursive: true });
  const temp = mkdtempSync(join(artifacts, "pi-compaction-parity-"));
  const agentDir = join(temp, "agent");
  const extension = join(temp, "provider.ts");
  const log = join(temp, "requests.jsonl");
  const release = join(temp, "release");
  let client: RpcClient | undefined;
  try {
    mkdirSync(agentDir);
    symlinkSync(fileURLToPath(new URL("../node_modules", import.meta.url)), join(temp, "node_modules"), "junction");
    writeFileSync(log, "");
    writeFileSync(join(agentDir, "settings.json"), JSON.stringify({
      compaction: { enabled: !["thinking", "fileops"].includes(scenario), reserveTokens: 47_000, keepRecentTokens: 10 },
      retry: { enabled: scenario === "summary-error", baseDelayMs: 1, maxRetries: 1 }, cacheWarming: "off",
    }));
    writeFileSync(extension, `
      import { appendFileSync, existsSync } from "node:fs";
      import { setTimeout as delay } from "node:timers/promises";
      import { createAssistantMessageEventStream, getCurrentSystemMessage, getSystemMessageText } from "@earendil-works/pi-ai";
      export default function(pi) {
        let overflowed = false;
        pi.on("session_before_compact", async () => {
          if (${JSON.stringify(scenario)} !== "summary-cancel") return;
          while (!existsSync(${JSON.stringify(release)})) await delay(10);
          return { cancel: true };
        });
        pi.registerCommand("summarize-branch", {
          description: "Summarize the branch before navigating",
          handler: (args, ctx) => ctx.navigateTree(args, { summarize: true }),
        });
        for (const name of ["read", "edit"]) pi.registerTool({
          name, label: name, description: "Record a file operation",
          parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
          async execute() { return { content: [{ type: "text", text: "FILE-RESULT" }], details: {} }; },
        });
        pi.registerProvider("compaction-parity", {
          baseUrl: "http://127.0.0.1:1", api: "compaction-parity", apiKey: "fixture",
          models: [{ id: "fixture", name: "Fixture", input: ["text"], reasoning: true,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
            contextWindow: 50_000, maxTokens: 1_000 }],
          streamSimple(model, context, options) {
            const summary = /summariz/i.test(context.systemPrompt ?? getSystemMessageText(getCurrentSystemMessage(context.messages)));
            appendFileSync(${JSON.stringify(log)}, JSON.stringify({ summary, context, options }) + "\\n");
            const last = JSON.stringify(context.messages.at(-1));
            const triggered = !summary && last.includes("TRIGGER");
            const scenario = ${JSON.stringify(scenario)};
            const overflow = triggered && scenario === "overflow" && !overflowed;
            if (overflow) overflowed = true;
            const text = summary ? "SUMMARY-OK" : triggered && scenario === "long" ? "Q".repeat(16_000) : "REPLY-OK";
            const input = triggered && (scenario === "input" || scenario.startsWith("summary-")) ? 40_000 : 10;
            const output = triggered && scenario === "long" ? 4_000 : 2;
            const cacheRead = triggered && scenario === "cacheRead" ? 40_000 : 0;
            const cacheWrite = triggered && scenario === "cacheWrite" ? 40_000 : 0;
            const totalTokens = triggered && scenario === "total" ? 40_002 :
              scenario === "cacheRead" || scenario === "cacheWrite" ? 0 : input + output;
            const message = { role: "assistant", api: model.api, provider: model.provider,
              model: model.id, timestamp: Date.now(), stopReason: overflow ? "error" : "stop",
              content: [{ type: "text", text: overflow ? "" : text }],
              usage: { input, output, cacheRead, cacheWrite, totalTokens,
                cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
              ...(overflow ? { errorMessage: "prompt is too long: 60000 tokens > 50000 maximum" } : {}) };
            if (!summary && scenario === "fileops" && context.messages.at(-1)?.role === "user" && last.includes("READ-FILES")) {
              message.stopReason = "toolUse";
              message.content = [
                { type: "toolCall", id: "read-only", name: "read", arguments: { path: "read-only.txt" } },
                { type: "toolCall", id: "read-modified", name: "read", arguments: { path: "modified.txt" } },
                { type: "toolCall", id: "edit-modified", name: "edit", arguments: { path: "modified.txt" } },
              ];
            }
            const stream = createAssistantMessageEventStream();
            stream.push({ type: "start", partial: message });
            if (summary && ["summary-error", "summary-abort"].includes(scenario)) {
              void (async () => {
                while (!existsSync(${JSON.stringify(release)}) && !options.signal?.aborted) await delay(10);
                const reason = options.signal?.aborted ? "aborted" : "error";
                stream.push({ type: "error", reason, error: {
                  ...message, stopReason: reason, errorMessage: "overloaded_error: Summary fixture failed",
                } });
                stream.end();
              })();
              return stream;
            }
            if (!overflow && message.stopReason !== "toolUse") {
              stream.push({ type: "text_start", contentIndex: 0, partial: message });
              stream.push({ type: "text_delta", contentIndex: 0, delta: text, partial: message });
              stream.push({ type: "text_end", contentIndex: 0, content: text, partial: message });
            }
            stream.push(overflow ? { type: "error", reason: "error", error: message } :
              { type: "done", reason: message.stopReason, message });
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
      cliPath, cwd: temp,
      env: { ...process.env, PI_CODING_AGENT_DIR: agentDir, PI_OFFLINE: "1" },
      args: ["--approve", "--no-session", "--no-mcp", "--no-context-files", "--no-skills",
        "--no-prompt-templates", "--system-prompt", "Fixture system", "--thinking", "off",
        "-e", extension, "--model", "compaction-parity/fixture"],
    });
    const events: unknown[] = [];
    client.onEvent((event) => events.push(event));
    await client.start();
    await client.promptAndWait("WARM-A with enough history to retain a recent turn after compaction");
    await client.promptAndWait("WARM-B with enough history to retain a recent turn after compaction");
    await client.promptAndWait("WARM-C with enough history to retain a recent turn after compaction");
    await verify(client, () => readFileSync(log, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line)), events, () => writeFileSync(release, ""));
  } finally {
    await client?.stop();
    rmSync(temp, { recursive: true, force: true });
  }
}

it("recovers Pi provider context overflow with compaction while ordinary retry is disabled", { timeout: 60_000 }, async () => {
  await withFixture("overflow", async (client, requests, events) => {
    await client.promptAndWait("TRIGGER");
    expect(requests()).toHaveLength(6);
    expect(requests().filter((request) => request.summary)).toHaveLength(1);
    expect(await client.getLastAssistantText()).toBe("REPLY-OK");
    expect(events).toContainEqual(expect.objectContaining({
      type: "compaction_end", reason: "overflow", aborted: false, result: expect.any(Object),
    }));
  });
});

it.each(["input", "cacheRead", "cacheWrite", "total"])(
  "uses provider %s usage to compact before the response settles",
  { timeout: 60_000 },
  async (scenario) => {
    await withFixture(scenario, async (client, requests, events) => {
      const start = events.length;
      await client.promptAndWait("TRIGGER");
      expect(requests().filter((request) => request.summary)).toHaveLength(1);
      const tail = events.slice(start) as { type: string; reason?: string; result?: unknown }[];
      const compacted = tail.findIndex((event) => event.type === "compaction_end" && !!event.result);
      expect(compacted).toBeGreaterThan(-1);
      expect(tail[compacted]!.reason).toBe("threshold");
      expect(tail.findIndex((event) => event.type === "agent_settled")).toBeGreaterThan(compacted);
    });
  },
);

it("compacts after a final successful long response before emitting agent_settled", { timeout: 60_000 }, async () => {
  await withFixture("long", async (client, requests, events) => {
    const start = events.length;
    await client.promptAndWait("TRIGGER");
    expect(await client.getLastAssistantText()).toHaveLength(16_000);
    expect(requests().filter((request) => request.summary)).toHaveLength(1);
    const tail = events.slice(start) as { type: string; result?: unknown }[];
    const compacted = tail.findIndex((event) => event.type === "compaction_end" && !!event.result);
    expect(compacted).toBeGreaterThan(-1);
    expect(tail.findIndex((event) => event.type === "agent_settled")).toBeGreaterThan(compacted);
  });
});

it("keeps thinking off in repeated compaction and branch summary requests", { timeout: 60_000 }, async () => {
  await withFixture("thinking", async (client, requests) => {
    await client.compact();
    await client.promptAndWait("AFTER-COMPACT with enough history to retain a recent turn after compaction");
    await client.promptAndWait("MORE-CONTEXT with enough history to retain a recent turn after compaction");
    await client.compact();
    await client.promptAndWait("AFTER-SECOND-COMPACT");
    const { entries } = await client.getEntries();
    const target = entries.find((entry) => entry.type === "message" && entry.message.role === "user");
    expect(target).toBeDefined();
    expect(await client.prompt(`/summarize-branch ${target!.id}`)).toBe("handled");
    const summaries = requests().filter((request) => request.summary);
    expect(summaries).toHaveLength(3);
    expect(summaries.every((request) => request.options.reasoning === undefined)).toBe(true);
  });
});

it("preserves read and modified file lists across consecutive built-in compactions", { timeout: 60_000 }, async () => {
  await withFixture("fileops", async (client, requests) => {
    await client.promptAndWait("READ-FILES");
    await client.promptAndWait("AFTER-FILES with enough history to retain a recent turn after compaction");
    await client.promptAndWait("MORE-HISTORY with enough history to retain a recent turn after compaction");
    for (let index = 0; index < 2; index++) {
      const result = await client.compact();
      expect(result.details).toEqual({ readFiles: ["read-only.txt"], modifiedFiles: ["modified.txt"] });
      expect(result.summary).toContain("<read-files>\nread-only.txt\n</read-files>");
      expect(result.summary).toContain("<modified-files>\nmodified.txt\n</modified-files>");
      await client.promptAndWait("AFTER-COMPACT with enough history to retain a recent turn after compaction");
      expect(JSON.stringify(requests().at(-1)!.context.messages)).toContain("<read-files>\\nread-only.txt\\n</read-files>");
      await client.promptAndWait("MORE-HISTORY with enough history to retain a recent turn after compaction");
    }
  });
});

it.each(["summary-error", "summary-cancel"])(
  "preserves the successful reply and queued follow-up after %s",
  { timeout: 60_000 },
  async (scenario) => {
    await withFixture(scenario, async (client, _requests, events, release) => {
      const started = Promise.withResolvers<void>();
      client.onEvent((event) => {
        if (event.type === "compaction_start") started.resolve();
      });
      const idle = client.waitForIdle(15_000);
      expect(await client.prompt("TRIGGER")).toBe("started");
      await started.promise;
      await client.followUp("QUEUED-AFTER-COMPACTION");
      release();
      await idle;
      const { entries } = await client.getEntries();
      const replies = entries.filter((entry) => entry.type === "message" && entry.message.role === "assistant");
      expect(replies).toHaveLength(5);
      expect(replies.every((entry) => entry.type === "message" && entry.message.role === "assistant" && entry.message.stopReason === "stop")).toBe(true);
      expect(await client.getLastAssistantText()).toBe("REPLY-OK");
      expect(events).toContainEqual(expect.objectContaining({
        type: "compaction_end", aborted: scenario === "summary-cancel",
      }));
      if (scenario === "summary-error") expect(events).toContainEqual(expect.objectContaining({
        type: "summarization_retry_scheduled", attempt: 1, maxAttempts: 1,
      }));
      expect(events.at(-1)).toEqual(expect.objectContaining({ type: "agent_settled", aborted: false }));
    });
  },
);

it("keeps explicit user abort observable while a post-response summary is blocked", { timeout: 60_000 }, async () => {
  await withFixture("summary-abort", async (client, _requests, events) => {
    const started = Promise.withResolvers<void>();
    client.onEvent((event) => {
      if (event.type === "compaction_start") started.resolve();
    });
    const idle = client.waitForIdle(15_000);
    expect(await client.prompt("TRIGGER")).toBe("started");
    await started.promise;
    await client.abort();
    await idle;
    expect(await client.getLastAssistantText()).toBe("REPLY-OK");
    expect(events).toContainEqual(expect.objectContaining({ type: "compaction_end", aborted: true }));
    expect(events.at(-1)).toEqual(expect.objectContaining({ type: "agent_settled", aborted: true }));
  });
});
