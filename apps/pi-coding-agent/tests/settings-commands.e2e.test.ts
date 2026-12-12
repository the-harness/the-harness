import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { InteractiveMode, type AgentSession, type SessionEntry } from "@earendil-works/pi-coding-agent";
import { expect, it, vi } from "vite-plus/test";
import { runPiMode } from "../src/pi-mode-runtime.ts";

async function withSession(inspect: (session: AgentSession, fixture: { temp: string; agentDir: string; requests: () => Record<string, unknown>[] }) => Promise<void>) {
  const artifacts = join(process.cwd(), "temp", "artifacts");
  mkdirSync(artifacts, { recursive: true });
  const temp = mkdtempSync(join(artifacts, "pi-settings-commands-"));
  const agentDir = join(temp, "agent");
  const extension = join(temp, "provider.ts");
  const log = join(temp, "requests.jsonl");
  mkdirSync(agentDir);
  symlinkSync(fileURLToPath(new URL("../node_modules", import.meta.url)), join(temp, "node_modules"), "junction");
  writeFileSync(join(agentDir, "settings.json"), JSON.stringify({
    defaultProvider: "settings-fixture", defaultModel: "reasoning", defaultThinkingLevel: "medium",
    steeringMode: "all", followUpMode: "all", cacheWarming: "off", compaction: { enabled: false },
    transport: "sse", thinkingBudgets: { medium: 789 }, httpIdleTimeoutMs: 7654,
    websocketConnectTimeoutMs: 4321,
    retry: { enabled: false, provider: { timeoutMs: 2345, maxRetries: 4, maxRetryDelayMs: 3456 } },
  }));
  writeFileSync(extension, `
    import { appendFileSync } from "node:fs";
    import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
    export default function(pi) {
      const cost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 };
      pi.registerProvider("settings-fixture", {
        api: "settings-fixture-api", baseUrl: "http://127.0.0.1:1", apiKey: "fixture-only",
        models: [true, false].map(reasoning => ({
          id: reasoning ? "reasoning" : "plain", name: "Fixture", input: ["text"], reasoning,
          contextWindow: 20000, maxTokens: 1000, cost,
        })),
        streamSimple(model, context, options) {
          const fields = ["transport", "thinkingBudgets", "timeoutMs", "websocketConnectTimeoutMs", "maxRetries", "maxRetryDelayMs", "reasoning"];
          appendFileSync(${JSON.stringify(log)}, JSON.stringify(Object.fromEntries(fields.map(key => [key, options?.[key] ?? null]))) + "\\n");
          const stream = createAssistantMessageEventStream();
          const message = { role: "assistant", api: model.api, provider: model.provider, model: model.id,
            content: [{ type: "text", text: "Fixture reply" }], stopReason: "stop", timestamp: Date.now(),
            usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost } };
          stream.push({ type: "done", reason: "stop", message }); stream.end();
          return stream;
        },
      });
      pi.registerVirtualModel({ provider: "settings-fixture", id: "auto", name: "Auto fixture",
        route() { return { model: { provider: "settings-fixture", id: "plain" }, thinkingLevel: "off" }; },
      });
    }
  `);
  const legacy = join(temp, "legacy.jsonl");
  const timestamp = new Date().toISOString();
  writeFileSync(legacy, [
    { type: "session", version: 3, id: crypto.randomUUID(), timestamp, cwd: temp },
    { type: "message", id: "user0001", parentId: null, timestamp,
      message: { role: "user", content: "Legacy conversation", timestamp: Date.now() } },
  ].map(entry => JSON.stringify(entry)).join("\n") + "\n");
  const run = vi.spyOn(InteractiveMode.prototype, "run").mockImplementation(async function() {
    await inspect((this as unknown as { session: AgentSession }).session, {
      temp, agentDir,
      requests: () => readFileSync(log, "utf8").trim().split("\n").map(line => JSON.parse(line)),
    });
  });
  vi.stubEnv("PI_OFFLINE", "1");
  try {
    expect(await runPiMode({
      cwd: temp, database: join(temp, "sessions.sqlite"), sessionReference: legacy,
      extensions: { agentDir, mode: "tui", paths: [extension], disabled: true, noMcp: true,
        noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
        trustOverride: true, toolOptions: { tools: ["read"] } },
    }, "tui", { messages: [], tuiMode: "regular" })).toBe(0);
  } finally {
    run.mockRestore();
    vi.unstubAllEnvs();
    rmSync(temp, { recursive: true, force: true });
  }
}

it("restores, persists and reloads queue modes and provider request settings", { timeout: 30_000 }, async () => {
  await withSession(async (session, { agentDir, requests }) => {
    expect([session.steeringMode, session.followUpMode]).toEqual(["all", "all"]);
    await session.prompt("Configured request");
    expect(requests()[0]).toMatchObject({
      transport: "sse", thinkingBudgets: { medium: 789 }, timeoutMs: 2345,
      websocketConnectTimeoutMs: 4321, maxRetries: 4, maxRetryDelayMs: 3456,
    });
    session.setSteeringMode("one-at-a-time");
    session.setFollowUpMode("one-at-a-time");
    await session.settingsManager.flush();
    const settingsPath = join(agentDir, "settings.json");
    const saved = JSON.parse(readFileSync(settingsPath, "utf8"));
    expect(saved).toMatchObject({ steeringMode: "one-at-a-time", followUpMode: "one-at-a-time" });
    delete saved.retry.provider.timeoutMs;
    saved.steeringMode = saved.followUpMode = "all";
    writeFileSync(settingsPath, JSON.stringify(saved));
    await session.reload();
    expect([session.steeringMode, session.followUpMode]).toEqual(["all", "all"]);
    await session.prompt("Idle fallback request");
    expect(requests().at(-1)?.timeoutMs).toBe(7654);
    writeFileSync(settingsPath, JSON.stringify({ ...saved, httpIdleTimeoutMs: 0 }));
    await session.reload();
    await session.prompt("Disabled timeout request");
    expect(requests().at(-1)?.timeoutMs).toBe(2_147_483_647);
  });
});

it("exports legacy tools, clamps cleared thinking defaults and writes bug report summaries", { timeout: 30_000 }, async () => {
  await withSession(async (session, { temp }) => {
    const output = await session.exportToHtml(join(temp, "legacy.html"));
    const html = readFileSync(output, "utf8");
    const encoded = html.match(/<script id="session-data" type="application\/json">([\s\S]*?)<\/script>/)?.[1];
    const exported: { entries: SessionEntry[]; tools: unknown[] } = JSON.parse(Buffer.from(encoded!, "base64").toString());
    expect(exported.entries.some(entry => entry.type === "message" && entry.message.role === "system")).toBe(false);
    expect(exported.tools).toEqual([expect.objectContaining({ name: "read", parameters: expect.any(Object) })]);

    const plain = session.modelRuntime.getAvailableSnapshot().find(model => model.provider === "settings-fixture" && model.id === "plain");
    await session.setModel(plain!);
    session.settingsManager.setModelThinkingLevel("settings-fixture", "plain", "off");
    session.settingsManager.setDefaultThinkingLevel("high");
    session.settingsManager.removeModelThinkingLevel("settings-fixture", "plain");
    expect(() => session.setThinkingLevel(session.settingsManager.getDefaultThinkingLevel()!)).not.toThrow();
    expect(session.thinkingLevel).toBe("off");
    const entries = session.sessionManager.getEntries().length;
    await expect(session.summarizeForBugReport({ hint: "Fixture issue", signal: new AbortController().signal }))
      .resolves.toBe("Fixture reply");
    expect(session.sessionManager.getEntries()).toHaveLength(entries);
    const auto = session.modelRuntime.getAvailableSnapshot().find(model => model.provider === "settings-fixture" && model.id === "auto");
    await session.setModel(auto!);
    await expect(session.summarizeForBugReport({ signal: new AbortController().signal })).resolves.toBe("Fixture reply");
    expect(session.model?.id).toBe("auto");
  });
});
