import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { RpcClient, type JsonAgentSessionEvent } from "@earendil-works/pi-coding-agent";
import { expect, it } from "vite-plus/test";
import { ensureBuiltPiCli, usePiTestDir } from "./cli-build.ts";

const PROVIDER_KEYS = [
  "ANTHROPIC_API_KEY", "ANTHROPIC_OAUTH_TOKEN", "ANTHROPIC_AUTH_TOKEN",
  "OPENAI_API_KEY", "DEEPSEEK_API_KEY", "GEMINI_API_KEY", "GOOGLE_API_KEY",
  "OPENROUTER_API_KEY", "MISTRAL_API_KEY", "GROQ_API_KEY", "XAI_API_KEY", "ZAI_API_KEY",
];

function isolatedEnv(agentDir: string): Record<string, string> {
  const env: NodeJS.ProcessEnv = { ...process.env, PI_CODING_AGENT_DIR: agentDir, PI_OFFLINE: "1" };
  for (const key of PROVIDER_KEYS) env[key] = "";
  return env as Record<string, string>;
}

it("defaults reasoning models to the medium thinking level and reports failed empty compactions", { timeout: 60_000 }, async () => {
  const temp = usePiTestDir("pi-cli-thinking-");
  const agentDir = join(temp, "agent");
  mkdirSync(agentDir);
  writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ retry: { enabled: false } }));
  writeFileSync(join(agentDir, "models.json"), JSON.stringify({
    providers: {
      fake: {
        baseUrl: "http://127.0.0.1:1/v1",
        api: "openai-completions",
        apiKey: "fake-key",
        models: [{
          id: "fake-model",
          name: "Fake Model",
          reasoning: true,
          input: ["text"],
          contextWindow: 200_000,
          maxTokens: 8_192,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        }],
      },
    },
  }));
  const rpc = new RpcClient({
    cliPath: ensureBuiltPiCli(), cwd: temp, env: isolatedEnv(agentDir),
    args: ["--no-session", "--approve", "--no-extensions", "--no-tools", "--no-context-files", "--no-skills"],
  });
  const events: JsonAgentSessionEvent[] = [];
  const unsubscribe = rpc.onEvent((event) => events.push(event));
  try {
    await rpc.start();
    expect((await rpc.getState()).thinkingLevel).toBe("medium");

    await expect(rpc.compact()).rejects.toThrow("Nothing to compact (session too small)");
    const end = events.findLast((event) => event.type === "compaction_end");
    expect(end).toMatchObject({
      type: "compaction_end",
      reason: "manual",
      errorMessage: "Compaction failed: Nothing to compact (session too small)",
    });
    expect(end).not.toHaveProperty("result");
  } finally {
    unsubscribe();
    await rpc.stop();
  }
});
