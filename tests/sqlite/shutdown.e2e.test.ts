import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "vite-plus/test";
import { createHarnessModules } from "../helpers/harness-modules.ts";

it("commits admitted SQLite writes when a later write is rejected during shutdown", async () => {
  const artifacts = join(process.cwd(), "temp", "artifacts");
  mkdirSync(artifacts, { recursive: true });
  const directory = mkdtempSync(join(artifacts, "sqlite-drain-"));
  const path = join(directory, "storage.db");
  const modules = await createHarnessModules();
  try {
    const [di, sqlite] = await Promise.all([
      modules.load<typeof import("../../packages/di/src/index.ts")>("/packages/di/src/index.ts"),
      modules.load<typeof import("../../packages/sqlite/src/index.ts")>(
        "/packages/sqlite/src/index.ts",
      ),
    ]);
    const open = () => {
      const scope = di.createRootScope();
      scope.provideAll([di.createDescriptor(sqlite.SqliteService, { path })]);
      return { scope, storage: scope.get(sqlite.SqliteService) };
    };

    const writer = open();
    try {
      writer.storage.createTable("entries", "value TEXT NOT NULL");
      writer.storage.write(() => [["INSERT INTO entries (value) VALUES (?)", "admitted"]]);
      const closing = writer.storage.close();
      const prepareLateWrite = vi.fn(
        () => [["INSERT INTO entries (value) VALUES (?)", "late"]] as const,
      );
      try {
        expect(() => writer.storage.write(prepareLateWrite)).toThrow("SQLite service is closing");
        expect(prepareLateWrite).not.toHaveBeenCalled();
      } finally {
        await closing;
      }
    } finally {
      writer.scope.dispose();
    }

    const reader = open();
    try {
      expect(reader.storage.read("SELECT value FROM entries")).toEqual([{ value: "admitted" }]);
    } finally {
      try {
        await reader.storage.close();
      } finally {
        reader.scope.dispose();
      }
    }
  } finally {
    await modules.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
