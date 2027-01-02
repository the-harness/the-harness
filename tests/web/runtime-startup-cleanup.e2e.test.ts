import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it, vi } from "vite-plus/test";
import * as web from "../../apps/web/src/server/scope.ts";
import * as di from "../../packages/di/src/index.ts";
import * as rpc from "../../packages/rpc/src/index.ts";
import { stubServerEnv } from "../helpers/test-lifecycle.ts";

it.each(["rethrows", "reports"] as const)(
  "releases SQLite and preserves the catalog when the Web setup watcher %s an error",
  async (watcherBehavior) => {
    const artifacts = join(process.cwd(), "temp", "artifacts");
    mkdirSync(artifacts, { recursive: true });
    const directory = mkdtempSync(join(artifacts, "web-failed-startup-"));
    stubServerEnv({
      HARNESS_DATA_DIR: directory,
      DEEPSEEK_BASE_URL: undefined,
      DEEPSEEK_CATALOG_URL: undefined,
    });

    try {
      const path = join(directory, "harness.db");
      const seed = new DatabaseSync(path);
      try {
        seed.exec(`
          CREATE TABLE workspaces (
            position INTEGER NOT NULL,
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            executors TEXT NOT NULL
          );
          INSERT INTO workspaces VALUES (0, 'legacy', 'Legacy workspace', '[{"folders":[{"$variants":["core:fs:path","core:fs:os"],"harnessId":"local","path":"/legacy"}]}]');
        `);
      } finally {
        seed.close();
      }

      const startupError = new Error("Web route registration failed");
      const registration = vi.spyOn(rpc.RpcServerService.prototype, "useHandlers");
      registration.mockImplementationOnce(() => {
        throw startupError;
      });
      const setup = di.Scope.prototype.setup;
      const setupWatcher = vi.spyOn(di.Scope.prototype, "setup");
      if (watcherBehavior === "reports") {
        setupWatcher.mockImplementation(function (this: ReturnType<typeof di.Scope.createRoot>, fn) {
          if (this.id !== "web-server") return setup.call(this, fn);
          try {
            setup.call(this, fn);
          } catch (error) {
            if (error !== startupError) throw error;
          }
        });
      }
      const exec = vi.spyOn(DatabaseSync.prototype, "exec");
      const openedDatabase = () => exec.mock.contexts[0] as DatabaseSync | undefined;
      try {
        expect(() => web.createServerScope()).toThrow(startupError);
        expect(exec.mock.calls[0]?.[0]).toContain("PRAGMA journal_mode = WAL");
        const opened = openedDatabase();
        expect(opened).toBeDefined();
        await vi.waitFor(() => expect(opened?.isOpen).toBe(false));
      } finally {
        const opened = openedDatabase();
        registration.mockRestore();
        setupWatcher.mockRestore();
        exec.mockRestore();
        if (opened?.isOpen) opened.close();
      }

      const reader = new DatabaseSync(path, { readOnly: true });
      try {
        expect(reader.prepare("SELECT executors FROM workspaces WHERE id = 'legacy'").get()).toEqual({
          executors: '[{"folders":[{"$variants":["core:fs:path","core:fs:os"],"harnessId":"local","path":"/legacy"}]}]',
        });
      } finally {
        reader.close();
      }
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  },
);
