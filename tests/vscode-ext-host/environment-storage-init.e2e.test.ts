import { expect, it, vi } from "vite-plus/test";
import * as di from "../../packages/di/src/index.ts";
import * as mcp from "../../packages/mcp/src/index.ts";
import * as sqlite from "../../packages/sqlite/src/index.ts";
import * as extHost from "../../packages/vscode-ext-host/src/index.ts";
it("defers ExtensionHostService environment storage table initialization to onServiceInit", async () => {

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
});
