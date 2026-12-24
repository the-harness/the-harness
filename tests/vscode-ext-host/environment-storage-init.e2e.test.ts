import { expect, it, vi } from "vite-plus/test";
import { createHarnessModules } from "../helpers/harness-modules.ts";

it("defers ExtensionHostService environment storage table initialization to onServiceInit", async () => {
  const harness = await createHarnessModules();
  try {
    const [di, mcp, sqlite, extHost] = await Promise.all([
      harness.load<typeof import("../../packages/di/src/index.ts")>("/packages/di/src/index.ts"),
      harness.load<typeof import("../../packages/mcp/src/index.ts")>("/packages/mcp/src/index.ts"),
      harness.load<typeof import("../../packages/sqlite/src/index.ts")>(
        "/packages/sqlite/src/index.ts",
      ),
      harness.load<typeof import("../../packages/vscode-ext-host/src/index.ts")>(
        "/packages/vscode-ext-host/src/index.ts",
      ),
    ]);

    const ensureTableSpy = vi.spyOn(sqlite.SqliteService.prototype, "ensureTable");
    const scope = di.Scope.createRoot();
    try {
      scope.provideAll([
        mcp.McpService,
        di.createDescriptor(sqlite.SqliteService, { path: ":memory:" }),
        extHost.ExtensionHostService,
      ]);
      scope.get(extHost.ExtensionHostService);
      expect(ensureTableSpy).not.toHaveBeenCalled();

      await scope.ready();
      expect(ensureTableSpy).toHaveBeenCalled();
      const store = scope.get(sqlite.SqliteService);
      expect(
        await store.read(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'extension_environments'",
        ),
      ).toEqual([{ name: "extension_environments" }]);
    } finally {
      ensureTableSpy.mockRestore();
      await scope.get(mcp.McpService).dispose();
      scope.dispose();
    }
  } finally {
    await harness.close();
  }
});
