import { expect, it, vi } from "vite-plus/test";
import { createHarnessModules } from "../helpers/harness-modules.ts";
import { serverCalls } from "../helpers/server-calls.ts";

it("publishes session summaries from SessionManager and SessionDigestStore", async () => {
  const modules = await createHarnessModules();
  vi.stubEnv("HARNESS_DATA_DIR", ":memory:");
  vi.stubEnv("HARNESS_SECRET_STORAGE_KEY_FILE", undefined);
  try {
    const [web, managerMod, sqlite, transport] = await Promise.all([
      modules.load<typeof import("../../apps/web/src/server/scope.ts")>("/apps/web/src/server/scope.ts"),
      modules.load<typeof import("../../packages/session-manager/src/index.ts")>("/packages/session-manager/src/index.ts"),
      modules.load<typeof import("../../packages/sqlite/src/index.ts")>("/packages/sqlite/src/index.ts"),
      modules.load<typeof import("../../packages/transport/src/index.ts")>("/packages/transport/src/index.ts"),
    ]);
    const root = web.createServerScope();
    await root.ready();
    const db = root.get(sqlite.SqliteService);
    try {
      const manager = root.get(managerMod.SessionManager);
      const server = serverCalls(root.get(transport.ServerTransport));
      await server.handleCall("session-digest.init", [], { id: "created", workspaceId: "default" });
      await server.handleCall("sessions.create", [], { id: "created", draft: true });
      await server.handleCall("session-title.rename", [], { id: "created", title: "Original" });
      await server.handleCall("workspace.setSessionRoots", [], {
        sessionId: "created",
        roots: ["/tmp/work"],
      });

      const expected = { id: "created" };
      const reader = server
        .handleStream("/stream/state-sync:sessions.items", [], undefined)[Symbol.asyncIterator]();
      try {
        expect((await reader.next()).value).toMatchObject({
          type: "snapshot", snapshot: { items: [expected] },
        });
      } finally {
        await reader.return(undefined);
      }
      await db.flush();
      expect(await db.read("SELECT id FROM session_catalog WHERE id = ?", "created"))
        .toEqual([{ id: "created" }]);
    } finally {
      root.dispose();
      await db.close();
    }
  } finally {
    vi.unstubAllEnvs();
    await modules.close();
  }
});
