import { spawnSync } from "node:child_process";
import { mkdirSync, renameSync } from "node:fs";
import { join } from "node:path";
import { RpcClient } from "@earendil-works/pi-coding-agent";
import { expect, it } from "vite-plus/test";
import { ensureBuiltPiCli, usePiTestDir } from "./cli-build.ts";

it(
  "keeps an in-memory session and its clone usable across scope replacement",
  { timeout: 60_000 },
  async () => {
    const temp = usePiTestDir("pi-cli-session-replacement-");
    const client = new RpcClient({
      cliPath: ensureBuiltPiCli(),
      cwd: temp,
      env: { ...process.env, PI_CODING_AGENT_DIR: join(temp, "agent"), DEEPSEEK_API_KEY: "local-only", PI_OFFLINE: "1" },
      model: "deepseek-flash",
      args: ["--no-session", "--no-extensions"],
    });

    try {
      await client.start();
      const originalId = (await client.getState()).sessionId;
      expect((await client.bash('node -p "13 * 17"')).output).toContain("221");
      await client.setSessionName("Original session");
      await client.setModel("deepseek", "deepseek-v4-pro");
      await client.setThinkingLevel("off");
      expect(await client.clone()).toEqual({ cancelled: false });
      expect((await client.getState()).sessionId).not.toBe(originalId);
      expect((await client.bash('node -p "17 * 19"')).output).toContain("323");
      expect(await client.switchSession(originalId)).toEqual({ cancelled: false });
      expect(await client.getState()).toMatchObject({
        sessionName: "Original session",
        model: { id: "deepseek-v4-pro" },
        thinkingLevel: "off",
      });
      const history = await client.getMessages();
      expect(history).toMatchObject([
        { role: "bashExecution", output: expect.stringContaining("221") },
      ]);
      expect(client.getStderr()).not.toContain("has been disposed");
    } finally {
      await client.stop();
    }
  },
);

it(
  "leaves the active session in place when RPC resumes a session with a missing directory",
  { timeout: 60_000 },
  async () => {
    const temp = usePiTestDir("pi-cli-missing-cwd-");
    const originalCwd = join(temp, "original");
    const env = { ...process.env, PI_CODING_AGENT_DIR: join(temp, "agent"), PI_OFFLINE: "1" };
    const cliPath = ensureBuiltPiCli();
    const args = ["--no-extensions", "--model", "deepseek-flash"];
    const original = new RpcClient({ cliPath, cwd: originalCwd, env, args });
    const fromAnotherFolder = new RpcClient({ cliPath, cwd: temp, env, args });
    try {
      mkdirSync(originalCwd);
      await original.start();
      await original.bash("pwd");
      const { sessionId: originalId, sessionFile: originalFile } = await original.getState();
      await original.stop();
      renameSync(originalCwd, join(temp, "moved"));

      await fromAnotherFolder.start();
      const activeId = (await fromAnotherFolder.getState()).sessionId;
      await expect(fromAnotherFolder.switchSession(originalId)).rejects.toThrow(
        `Stored session working directory does not exist: ${originalCwd}`,
      );
      expect((await fromAnotherFolder.getState()).sessionId).toBe(activeId);

      const startup = spawnSync(
        process.execPath,
        [cliPath, ...args, "--session", originalFile!, "--mode", "rpc"],
        { cwd: temp, env, encoding: "utf8", timeout: 15_000 },
      );
      expect(startup.status).toBe(1);
      expect(startup.stderr).toContain(
        `Stored session working directory does not exist: ${originalCwd}`,
      );
      expect(startup.stderr).toContain(`Current working directory: ${temp}`);
    } finally {
      await original.stop();
      await fromAnotherFolder.stop();
    }
  },
);
