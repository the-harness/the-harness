import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { RpcClient } from "@earendil-works/pi-coding-agent";
import { expect, it } from "vite-plus/test";
import { ensureBuiltPiCli, usePiTestDir } from "./cli-build.ts";

it("lists the built-in llama.cpp extension command over RPC", { timeout: 60_000 }, async () => {
  const temp = usePiTestDir("pi-cli-llama-");
  const agentDir = join(temp, "agent");
  let client: RpcClient | undefined;
  try {
    mkdirSync(agentDir);
    writeFileSync(join(agentDir, "models.json"), JSON.stringify({
      providers: {
        fake: {
          baseUrl: "http://127.0.0.1:1/v1",
          api: "openai-completions",
          apiKey: "fake-key",
          authHeader: true,
          models: [{
            id: "fake-model",
            name: "Fake Model",
            reasoning: false,
            input: ["text"],
            contextWindow: 200_000,
            maxTokens: 8192,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
          }],
        },
      },
    }));
    const rpc = new RpcClient({
      cliPath: ensureBuiltPiCli(),
      cwd: temp,
      env: { ...process.env, PI_CODING_AGENT_DIR: agentDir, PI_OFFLINE: "1" },
      model: "fake/fake-model",
      args: ["--no-session", "--approve"],
    });
    client = rpc;
    await rpc.start();
    const commands = await rpc.getCommands();
    expect(commands).toEqual(expect.arrayContaining([expect.objectContaining({
      name: "llama",
      description: "Manage llama.cpp router models",
      source: "extension",
    })]));
  } finally {
    await client?.stop();
  }
});
