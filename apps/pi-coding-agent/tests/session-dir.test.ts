import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { RpcClient } from "@earendil-works/pi-coding-agent";
import { expect, it } from "vite-plus/test";
import { ensureBuiltPiCli, usePiTestDir } from "./cli-build.ts";

it("stores the session database in the configured session directory", { timeout: 60_000 }, async () => {
  const temp = usePiTestDir("pi-cli-session-dir-");
  const agent = join(temp, "agent");
  const cwd = join(temp, "project");
  mkdirSync(agent);
  mkdirSync(cwd);
  const cliPath = ensureBuiltPiCli();
  writeFileSync(join(agent, "models.json"), JSON.stringify({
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
  }));
  const env = {
    ...process.env,
    PI_CODING_AGENT_DIR: agent,
  };
  async function openSessionFile(settings: object, args: string[]): Promise<string | undefined> {
    writeFileSync(join(agent, "settings.json"), JSON.stringify(settings));
    const client = new RpcClient({
      cliPath,
      cwd,
      env,
      model: "fake/fake-model",
      args: ["--offline", "--approve", ...args],
    });
    try {
      await client.start();
      const state = await client.getState();
      return state.sessionFile?.slice(0, -(state.sessionId.length + 1));
    } finally {
      await client.stop();
    }
  }

  const configured = join(temp, "configured-sessions");
  expect(await openSessionFile({ sessionDir: configured }, [])).toBe(join(configured, "harness.sqlite"));
  expect(existsSync(join(configured, "harness.sqlite"))).toBe(true);
  expect(existsSync(join(agent, "sessions"))).toBe(false);

  const flag = join(temp, "flag-sessions");
  expect(await openSessionFile({ sessionDir: join(temp, "ignored-sessions") }, ["--session-dir", flag]))
    .toBe(join(flag, "harness.sqlite"));
  expect(existsSync(join(temp, "ignored-sessions", "harness.sqlite"))).toBe(false);

  expect(await openSessionFile({ sessionDir: "relative-sessions" }, []))
    .toBe(join(cwd, "relative-sessions", "harness.sqlite"));
  expect(existsSync(join(cwd, "relative-sessions", "harness.sqlite"))).toBe(true);
});
