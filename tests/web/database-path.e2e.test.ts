import { expect, it, vi } from "vite-plus/test";
import * as web from "../../apps/web/src/server/scope.ts";
import * as secrets from "../../packages/secret-storage/src/index.ts";
import * as sqlite from "../../packages/sqlite/src/index.ts";
import { stubServerEnv } from "../helpers/test-lifecycle.ts";

it("rejects an empty Web database path and accepts explicit in-memory storage", async () => {
  stubServerEnv({ HARNESS_DATA_DIR: "" });
  let scope: ReturnType<typeof web.createServerScope> | undefined;
  try {
    expect(() => {
      scope = web.createServerScope();
    }).toThrow("HARNESS_DATA_DIR must specify a data directory path when set.");

    vi.stubEnv("HARNESS_DATA_DIR", ":memory:");
    scope = web.createServerScope();
    expect(scope.get(sqlite.SqliteService).read("SELECT 1 AS value")).toEqual([{ value: 1 }]);
    const extensionSecrets = scope.get(secrets.SecretStorageService);
    expect(() => extensionSecrets.get("fixture.extension", "token"))
      .toThrow("Extension secret storage is not configured.");
  } finally {
    if (scope) {
      const database = scope.get(sqlite.SqliteService);
      scope.dispose();
      await database.close();
    }
  }
});
