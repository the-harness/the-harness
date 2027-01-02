import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { RpcClient } from "@earendil-works/pi-coding-agent";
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

it("only exposes models whose provider has configured credentials", { timeout: 60_000 }, async () => {
  const temp = usePiTestDir("pi-cli-model-catalog-");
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
          reasoning: false,
          input: ["text"],
          contextWindow: 200_000,
          maxTokens: 8_192,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        }],
      },
    },
  }));
  const cliPath = ensureBuiltPiCli();
  async function session(
    args: string[],
    run: (rpc: RpcClient) => Promise<void>,
    env: Record<string, string> = {},
  ) {
    const rpc = new RpcClient({
      cliPath, cwd: temp, env: { ...isolatedEnv(agentDir), ...env },
      args: ["--no-session", "--approve", "--no-extensions", "--no-tools", "--no-context-files", "--no-skills", ...args],
    });
    try {
      await rpc.start();
      await run(rpc);
    } finally {
      await rpc.stop();
    }
  }

  await session([], async (rpc) => {
    const models = await rpc.getAvailableModels();
    expect(models.map(({ provider, id }) => `${provider}/${id}`)).toEqual(["fake/fake-model"]);
    expect((await rpc.getState()).model).toMatchObject({ provider: "fake", id: "fake-model" });
  });
  await session(["--models", "deepseek/deepseek-flash"], async (rpc) => {
    expect((await rpc.getAvailableModels()).some(({ provider }) => provider === "deepseek")).toBe(false);
    expect((await rpc.getState()).model).toMatchObject({ provider: "fake", id: "fake-model" });
  });
  await session(["--model", "fake/fake-model"], async (rpc) => {
    const models = await rpc.getAvailableModels();
    expect(models.some(({ provider }) => provider === "deepseek")).toBe(false);
  }, { ANTHROPIC_AUTH_TOKEN: "anthropic-fixture-token" });
});
