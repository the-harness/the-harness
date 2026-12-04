import { expect, it, vi } from "vite-plus/test";
import { createHarnessModules } from "../helpers/harness-modules.ts";
import { serverCalls } from "../helpers/server-calls.ts";

it("publishes and persists the summary accepted when a session is restored", async () => {
  const modules = await createHarnessModules();
  vi.stubEnv("HARNESS_CHAT_DB", ":memory:");
  vi.stubEnv("HARNESS_SECRET_STORAGE_KEY_FILE", undefined);
  try {
    const [web, catalog, sqlite, transport] = await Promise.all([
      modules.load<typeof import("../../apps/web/src/server/scope.ts")>("/apps/web/src/server/scope.ts"),
      modules.load<typeof import("../../packages/session-catalog/src/index.ts")>("/packages/session-catalog/src/index.ts"),
      modules.load<typeof import("../../packages/sqlite/src/index.ts")>("/packages/sqlite/src/index.ts"),
      modules.load<typeof import("../../packages/transport/src/index.ts")>("/packages/transport/src/index.ts"),
    ]);
    const root = web.createServerScope();
    const db = root.get(sqlite.SqliteService);
    try {
      const sessions = root.get(catalog.SessionCatalog);
      const input = {
        id: "restored", workspaceId: "default", createdAt: 1, updatedAt: 2,
        title: "Original", meta: { settings: { mode: "first" } },
      };
      sessions.restore([input]);
      input.title = "Outside edit";
      input.meta.settings.mode = "second";

      const expected = { title: "Original", meta: { settings: { mode: "first" } } };
      expect(sessions.get("restored")).toMatchObject(expected);
      const reader = serverCalls(root.get(transport.ServerTransport))
        .handleStream("/stream/state-sync:sessions.items", [], undefined)[Symbol.asyncIterator]();
      try {
        expect((await reader.next()).value).toMatchObject({
          type: "snapshot", snapshot: { items: [expected] },
        });
      } finally {
        await reader.return(undefined);
      }
      await db.flush();
      expect(db.read("SELECT title, meta FROM session_catalog WHERE id = ?", input.id))
        .toEqual([{ title: expected.title, meta: JSON.stringify(expected.meta) }]);
    } finally {
      root.dispose();
      await db.close();
    }
  } finally {
    vi.unstubAllEnvs();
    await modules.close();
  }
});
