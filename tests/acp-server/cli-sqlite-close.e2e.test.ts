import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vite-plus/test";

function createTempDir(prefix: string): string {
  const artifacts = join(process.cwd(), "temp", "artifacts");
  mkdirSync(artifacts, { recursive: true });
  return mkdtempSync(join(artifacts, prefix));
}

describe("acp cli shutdown", () => {
  it("flushes and closes SQLite before exiting", { timeout: 20_000 }, async () => {
    const dir = createTempDir("acp-cli-sqlite-close-");
    const dbPath = join(dir, "harness.db");
    const cliPath = join(process.cwd(), "apps", "acp", "src", "cli.ts");

    try {
      const child = spawn(
        process.execPath,
        ["--import", "vite-plus/register", cliPath, "--db", dbPath],
        {
          cwd: process.cwd(),
          env: {
            ...process.env,
            HARNESS_DATA_DIR: dir,
          },
          stdio: ["pipe", "pipe", "pipe"],
        },
      );

      let stderr = "";
      child.stderr.on("data", (chunk: Buffer) => {
        stderr += chunk.toString("utf8");
      });

      const responses = new Map<number, Record<string, unknown>>();
      const waiters = new Map<number, (msg: Record<string, unknown>) => void>();
      let stdoutBuf = "";
      child.stdout.on("data", (chunk: Buffer) => {
        stdoutBuf += chunk.toString("utf8");
        for (;;) {
          const newline = stdoutBuf.indexOf("\n");
          if (newline === -1) break;
          const line = stdoutBuf.slice(0, newline).trim();
          stdoutBuf = stdoutBuf.slice(newline + 1);
          if (!line) continue;
          const msg = JSON.parse(line) as Record<string, unknown>;
          if (typeof msg.id === "number") {
            responses.set(msg.id, msg);
            waiters.get(msg.id)?.(msg);
            waiters.delete(msg.id);
          }
        }
      });

      const request = (id: number, method: string, params: unknown) =>
        new Promise<Record<string, unknown>>((resolve, reject) => {
          const existing = responses.get(id);
          if (existing) {
            resolve(existing);
            return;
          }
          waiters.set(id, resolve);
          child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`, (err) => {
            if (err) reject(err);
          });
        });

      const initRes = await request(1, "initialize", { protocolVersion: 1, clientCapabilities: {} });
      expect(initRes.error).toBeUndefined();

      const sessionRes = await request(2, "session/new", { cwd: dir, mcpServers: [] });
      expect(sessionRes.error).toBeUndefined();
      const sessionId = (sessionRes.result as { sessionId: string }).sessionId;

      const exitCode = await new Promise<number | null>((resolve, reject) => {
        child.once("error", reject);
        child.once("exit", (code) => resolve(code));
        child.stdin.end();
      });

      expect(exitCode, stderr).toBe(0);
      expect(existsSync(`${dbPath}-wal`)).toBe(false);

      const db = new DatabaseSync(dbPath, { readOnly: true });
      try {
        const row = db
          .prepare("SELECT id FROM session_digests WHERE id = ?")
          .get(sessionId) as { id: string } | undefined;
        expect(row?.id).toBe(sessionId);
      } finally {
        db.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
