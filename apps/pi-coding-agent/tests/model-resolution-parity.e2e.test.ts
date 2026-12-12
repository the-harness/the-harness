import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { RpcClient } from "@earendil-works/pi-coding-agent";
import { afterAll, beforeAll, expect, it } from "vite-plus/test";

let temp: string;
let cli: string;
let origin: string;
const requests: { model: string }[] = [];
const server = createServer(async (request, response) => {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk);
  const payload = JSON.parse(Buffer.concat(chunks).toString()) as { model: string };
  requests.push(payload);
  response.writeHead(200, { "content-type": "text/event-stream" });
  const events = [
    { choices: [{ index: 0, delta: { role: "assistant", content: payload.model }, finish_reason: null }] },
    { choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 2 } },
  ];
  response.end(events.map((event) => `data: ${JSON.stringify({ id: "fixture", model: payload.model, ...event })}\n\n`).join("") + "data: [DONE]\n\n");
});

beforeAll(async () => {
  const artifacts = join(process.cwd(), "temp", "artifacts");
  mkdirSync(artifacts, { recursive: true });
  temp = mkdtempSync(join(artifacts, "pi-model-parity-"));
  cli = process.env.HARNESS_PI_TEST_CLI ?? join(temp, "dist", "cli.js");
  if (!process.env.HARNESS_PI_TEST_CLI) {
    symlinkSync(fileURLToPath(new URL("../node_modules", import.meta.url)), join(temp, "node_modules"), "junction");
    execFileSync("pnpm", ["--filter", "@harness/pi-coding-agent-cli", "build", "--outDir", join(temp, "dist")]);
  }
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected a fixture port");
  origin = `http://127.0.0.1:${address.port}`;
}, 60_000);

afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  rmSync(temp, { recursive: true, force: true });
});

function fixture(providers: object, settings: object = {}) {
  const cwd = mkdtempSync(join(temp, "case-"));
  const agentDir = join(cwd, "agent");
  mkdirSync(agentDir);
  writeFileSync(join(agentDir, "models.json"), JSON.stringify({ providers }));
  writeFileSync(join(agentDir, "auth.json"), "{}");
  writeFileSync(join(agentDir, "settings.json"), JSON.stringify({
    compaction: { enabled: false }, retry: { enabled: false }, ...settings,
  }));
  const env = { ...process.env, PI_CODING_AGENT_DIR: agentDir, PI_OFFLINE: "1" } as Record<string, string>;
  for (const key of Object.keys(env)) {
    if (/(?:API_KEY|AUTH_TOKEN|OAUTH_TOKEN|ACCESS_TOKEN)$/.test(key)) env[key] = "";
  }
  return { cwd, env };
}

function model(id: string) {
  return {
    id, name: id, reasoning: false, input: ["text"], contextWindow: 100_000, maxTokens: 8_000,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  };
}

function provider(...ids: string[]) {
  return {
    api: "openai-completions", baseUrl: `${origin}/v1`, apiKey: "fixture-key", models: ids.map(model),
  };
}

const flags = ["--approve", "--no-extensions", "--no-mcp", "--no-tools", "--no-context-files", "--no-skills", "--no-prompt-templates"];

async function session(options: ReturnType<typeof fixture>, args: string[], run: (rpc: RpcClient) => Promise<void>) {
  const rpc = new RpcClient({ cliPath: cli, ...options, args: [...flags, ...args] });
  try {
    await rpc.start();
    await run(rpc);
  } finally {
    await rpc.stop();
  }
}

function restoreFile(cwd: string): string {
  const path = join(cwd, "restore.jsonl");
  const timestamp = "2026-12-08T00:00:00.000Z";
  writeFileSync(path, [
    { type: "session", version: 3, id: "model-restore-fixture", timestamp, cwd },
    { type: "model_change", id: "m1", parentId: null, timestamp, provider: "fixture", modelId: "removed" },
    { type: "thinking_level_change", id: "t1", parentId: "m1", timestamp, thinkingLevel: "off" },
    { type: "message", id: "u1", parentId: "t1", timestamp, message: { role: "user", content: [{ type: "text", text: "existing message" }], timestamp: Date.parse(timestamp) } },
  ].map((entry) => JSON.stringify(entry)).join("\n") + "\n");
  return path;
}

it("PI-007 accepts and sends a provider custom model id", { timeout: 30_000 }, async () => {
  await session(fixture({ fixture: provider("alpha", "beta") }), ["--no-session", "--model", "fixture/unlisted"], async (rpc) => {
    expect((await rpc.getState()).model).toMatchObject({ provider: "fixture", id: "unlisted" });
    expect(rpc.getStderr()).toContain('Model "unlisted" not found for provider "fixture". Using custom model id.');
    await Promise.all([rpc.waitForIdle(15_000), rpc.prompt("Which model?")]);
    expect(await rpc.getLastAssistantText()).toBe("unlisted");
    expect(requests.at(-1)?.model).toBe("unlisted");
  });
});

it("PI-008 uses the provider default on first startup", { timeout: 30_000 }, async () => {
  await session(fixture({ openai: { apiKey: "fixture-key" } }), ["--no-session"], async (rpc) => {
    expect((await rpc.getState()).model).toMatchObject({ provider: "openai", id: "gpt-6.2-sol" });
  });
});

it("PI-009 falls back to the configured default when restoring a removed model", { timeout: 30_000 }, async () => {
  const options = fixture({ fixture: provider("alpha", "beta") }, { defaultProvider: "fixture", defaultModel: "beta" });
  await session(options, ["--models", "fixture/alpha", "--session", restoreFile(options.cwd)], async (rpc) => {
    expect((await rpc.getState()).model).toMatchObject({ provider: "fixture", id: "beta" });
  });
});

it("PI-010 warns when a restored model is replaced", { timeout: 30_000 }, async () => {
  const options = fixture({ fixture: provider("alpha", "beta") }, { defaultProvider: "fixture", defaultModel: "beta" });
  await session(options, ["--session", restoreFile(options.cwd)], async (rpc) => {
    await rpc.getState();
    expect(rpc.getStderr()).toContain("Could not restore model fixture/removed. Using fixture/beta");
  });
});

it("PI-011 exposes and streams configured DeepSeek models and metadata", { timeout: 30_000 }, async () => {
  await session(fixture({ deepseek: provider("configured-pro") }), ["--no-session", "--model", "deepseek/configured-pro"], async (rpc) => {
    expect((await rpc.getState()).model).toMatchObject({ provider: "deepseek", id: "configured-pro" });
    await Promise.all([rpc.waitForIdle(15_000), rpc.prompt("Which model?")]);
    expect(await rpc.getLastAssistantText()).toBe("configured-pro");
    expect(requests.at(-1)?.model).toBe("configured-pro");
  });
  await session(fixture({ deepseek: {
    apiKey: "fixture-key", modelOverrides: { "deepseek-v4-pro": { contextWindow: 123_456, maxTokens: 4_567 } },
  } }), ["--no-session", "--model", "deepseek/deepseek-v4-pro"], async (rpc) => {
    const expected = { provider: "deepseek", id: "deepseek-v4-pro", contextWindow: 123_456, maxTokens: 4_567 };
    expect((await rpc.getState()).model).toMatchObject(expected);
    expect((await rpc.getAvailableModels()).find(({ id }) => id === "deepseek-v4-pro")).toMatchObject(expected);
  });
});

it("PI-012 reports invalid model configuration when no model is available", () => {
  const options = fixture({ oops: { api: "bad-api" } });
  const result = spawnSync(process.execPath, [cli, ...flags, "--list-models"], { ...options, encoding: "utf8", timeout: 15_000 });
  expect(result.status).toBe(0);
  expect(result.stderr).toContain("Warning: errors loading models.json:");
  expect(result.stderr).toContain('Provider "oops"');
  expect(result.stderr).toContain('must specify "baseUrl"');
});
