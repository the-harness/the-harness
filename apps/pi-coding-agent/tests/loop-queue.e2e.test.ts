import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { RpcClient } from "@earendil-works/pi-coding-agent";
import { afterAll, beforeAll, expect, it } from "vite-plus/test";

let build: string;
let buildTemp: string | undefined;

beforeAll(() => {
  if (process.env.HARNESS_PI_TEST_CLI) {
    build = process.env.HARNESS_PI_TEST_CLI;
    return;
  }
  const artifacts = join(process.cwd(), "temp", "artifacts");
  mkdirSync(artifacts, { recursive: true });
  buildTemp = mkdtempSync(join(artifacts, "pi-loop-build-"));
  execFileSync("pnpm", [
    "--filter", "@harness/pi-coding-agent-cli", "build", "--outDir", buildTemp,
  ]);
  build = join(buildTemp, "cli.js");
}, 60_000);

afterAll(() => {
  if (buildTemp) rmSync(buildTemp, { recursive: true, force: true });
});

async function openFixture() {
  const artifacts = join(process.cwd(), "temp", "artifacts");
  mkdirSync(artifacts, { recursive: true });
  const temp = mkdtempSync(join(artifacts, "pi-loop-queues-"));
  const agentDir = join(temp, "agent");
  const requests = join(temp, "requests.jsonl");
  const extension = join(temp, "provider.ts");
  mkdirSync(agentDir);
  symlinkSync(fileURLToPath(new URL("../node_modules", import.meta.url)), join(temp, "node_modules"), "junction");
  writeFileSync(join(agentDir, "settings.json"), JSON.stringify({
    compaction: { enabled: false },
    retry: { enabled: true, baseDelayMs: 1_000, maxRetries: 1 },
  }));
  writeFileSync(extension, `
    import { appendFileSync } from "node:fs";
    import { setTimeout } from "node:timers/promises";
    import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
    export default function(pi) {
      let failed = false;
      pi.on("before_agent_start", ({ prompt }) => {
        if (prompt !== "START-STEER") return;
        pi.sendUserMessage("EARLY-ONE", { deliverAs: "steer" });
        pi.sendUserMessage("EARLY-TWO", { deliverAs: "steer" });
      });
      pi.on("input", async ({ text }) => {
        if (text.startsWith("EARLY-")) await setTimeout(20);
      });
      pi.registerProvider("queue-fixture", {
        api: "queue-api", baseUrl: "http://127.0.0.1:1", apiKey: "fixture-only",
        models: [{ id: "fixture", name: "Fixture", input: ["text"], reasoning: false,
          contextWindow: 50000, maxTokens: 1000,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }],
        streamSimple(model, context) {
          appendFileSync(${JSON.stringify(requests)}, JSON.stringify(context.messages) + "\\n");
          const stream = createAssistantMessageEventStream();
          const last = JSON.stringify(context.messages.at(-1));
          const error = last.includes("RETRY-ERROR") && !failed;
          if (error) failed = true;
          const content = [{ type: "text", text: "REPLY-OK" }];
          const message = { role: "assistant", content, api: model.api,
            provider: model.provider, model: model.id, timestamp: Date.now(),
            stopReason: error ? "error" : "stop",
            ...(error ? { errorMessage: "overloaded_error" } : {}),
            usage: { input: 10, output: 2, cacheRead: 0, cacheWrite: 0,
              totalTokens: 12,
              cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
          stream.push(error ? { type: "error", reason: "error", error: message }
            : { type: "done", reason: message.stopReason, message });
          stream.end();
          return stream;
        },
      });
    }
  `);
  const client = new RpcClient({
    cliPath: build,
    cwd: temp,
    env: { ...process.env, PI_CODING_AGENT_DIR: agentDir, PI_OFFLINE: "1" },
    args: ["--no-session", "--approve", "--model", "queue-fixture/fixture", "-e", extension],
  });
  await client.start();
  return {
    client,
    readRequests: (): { role: string; content?: unknown }[][] =>
      readFileSync(requests, "utf8").trim().split("\n").map((line) => JSON.parse(line)),
    async close() {
      await client.stop();
      rmSync(temp, { recursive: true, force: true });
    },
  };
}

it.each(["all", "one-at-a-time"] as const)(
  "includes startup steering in the first request using %s queue mode",
  { timeout: 20_000 },
  async (mode) => {
    const fixture = await openFixture();
    try {
      await fixture.client.setSteeringMode(mode);
      await fixture.client.promptAndWait("START-STEER", undefined, 10_000);
      const requests = fixture.readRequests();
      expect(requests).toHaveLength(mode === "all" ? 1 : 2);
      expect(JSON.stringify(requests[0])).toContain("EARLY-ONE");
      expect(JSON.stringify(requests[mode === "all" ? 0 : 1])).toContain("EARLY-TWO");
      const users = requests[0]!.filter(({ role }) => role === "user");
      expect(JSON.stringify(users)).toMatch(/START-STEER.*EARLY-ONE/);
      if (mode === "one-at-a-time") expect(JSON.stringify(users)).not.toContain("EARLY-TWO");
    } finally {
      await fixture.close();
    }
  },
);

it.each([false, true])("defers Bash context throughout retry waiting (cancel=%s)", { timeout: 20_000 }, async (cancel) => {
  const fixture = await openFixture();
  try {
    const retry = Promise.withResolvers<void>();
    const unsubscribe = fixture.client.onEvent((event) => {
      if (event.type === "auto_retry_start") retry.resolve();
    });
    try {
      const idle = fixture.client.waitForIdle(10_000);
      await fixture.client.prompt("RETRY-ERROR");
      await retry.promise;
      expect(await fixture.client.bash("printf BASH-DURING-RETRY")).toMatchObject({ output: "BASH-DURING-RETRY" });
      if (cancel) await fixture.client.abortRetry();
      await idle;
      const retryRequests = fixture.readRequests();
      expect(retryRequests).toHaveLength(cancel ? 1 : 2);
      expect(JSON.stringify(retryRequests)).not.toContain("BASH-DURING-RETRY");
      await fixture.client.promptAndWait("CHECK-BASH-HISTORY", undefined, 10_000);
      expect(JSON.stringify(fixture.readRequests().at(-1))).toContain("BASH-DURING-RETRY");
    } finally {
      unsubscribe();
    }
  } finally {
    await fixture.close();
  }
});
