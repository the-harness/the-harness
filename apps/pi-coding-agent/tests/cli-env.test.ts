import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { RpcClient } from "@earendil-works/pi-coding-agent";
import { expect, it } from "vite-plus/test";
import { ensureBuiltPiCli, usePiTestDir } from "./cli-build.ts";

it.skipIf(process.platform === "win32")(
  "exposes the Pi process markers and resolves bash to /bin/bash",
  { timeout: 60_000 },
  async () => {
    const temp = usePiTestDir("pi-cli-env-");
    const agentDir = join(temp, "agent");
    // A local provider with its own credentials keeps model resolution independent of
    // ambient API keys and of whether built-in providers are configured.
    mkdirSync(agentDir, { recursive: true });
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
            maxTokens: 8192,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
          }],
        },
      },
    }, null, 2));
    const client = new RpcClient({
      cliPath: ensureBuiltPiCli(),
      cwd: temp,
      env: { ...process.env, HOME: temp, PI_CODING_AGENT_DIR: "~/agent", PI_OFFLINE: "YeS" },
      model: "fake/fake-model",
      args: ["--no-session", "--no-approve", "--no-extensions"],
    });
    try {
      await client.start();

      const env = await client.bash(
        `printf '%s|%s|%s|%s' "$AI_AGENT" "$PI_CODING_AGENT" "$PI_OFFLINE" "$PI_SKIP_VERSION_CHECK"`,
      );
      expect(env).toMatchObject({ output: "pi|true|1|1", exitCode: 0, cancelled: false });

      const missing = await client.bash("definitely-not-a-command");
      expect(missing).toMatchObject({ exitCode: 127, cancelled: false });
      expect(missing.output).toContain(`${existsSync("/bin/bash") ? "/bin/bash" : "bash"}:`);
      expect(missing.output).toContain("definitely-not-a-command: command not found");
    } finally {
      await client.stop();
    }
  },
);
