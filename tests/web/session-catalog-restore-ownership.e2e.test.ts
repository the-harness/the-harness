import { expect, it, vi } from "vite-plus/test";
import { createHarnessModules } from "../helpers/harness-modules.ts";
import { serverCalls } from "../helpers/server-calls.ts";
import { createOwnerMeta } from "../helpers/access.ts";

it("publishes session summaries from SessionManager and SessionDigestStore", async () => {
  const modules = await createHarnessModules();
  const ownerMeta = await createOwnerMeta(modules.load);
  vi.stubEnv("HARNESS_DATA_DIR", ":memory:");
  vi.stubEnv("HARNESS_SECRET_STORAGE_KEY_FILE", undefined);
  try {
    const [web, sqlite, transport, fs, identity, variants] = await Promise.all([
      modules.load<typeof import("../../apps/web/src/server/scope.ts")>(
        "/apps/web/src/server/scope.ts",
      ),
      modules.load<typeof import("../../packages/sqlite/src/index.ts")>(
        "/packages/sqlite/src/index.ts",
      ),
      modules.load<typeof import("../../packages/transport/src/index.ts")>(
        "/packages/transport/src/index.ts",
      ),
      modules.load<typeof import("../../packages/fs/src/index.ts")>("/packages/fs/src/index.ts"),
      modules.load<typeof import("../../packages/harness-identity/src/index.ts")>(
        "/packages/harness-identity/src/index.ts",
      ),
      modules.load<typeof import("../../packages/variants/src/index.ts")>(
        "/packages/variants/src/index.ts",
      ),
    ]);
    const root = web.createServerScope({ mockLlm: true });
    await root.ready();
    const db = root.get(sqlite.SqliteService);
    try {
      const server = serverCalls(root.get(transport.ServerTransport), ownerMeta);
      const folder = variants.serializeValue(
        fs.OsFsPath.create({
          harnessId: root.get(identity.HarnessIdentityService).id,
          path: "/tmp/work",
        }),
      );
      await server.handleCall("session-digest.init", [], { id: "created", workspaceId: "default" });
      await server.handleCall("sessions.create", [], { id: "created", draft: true });
      await server.handleCall("session-title.rename", [], { id: "created", title: "Original" });
      await server.handleCall("workspaceBrowse.setSessionRoots", [], {
        sessionId: "created",
        roots: [folder],
      });

      async function snapshot(route: string) {
        const reader = server.handleStream(`state-sync:${route}`, []);
        try {
          return (await reader.next()).value;
        } finally {
          await reader.return(undefined);
        }
      }
      expect(await snapshot("sessions.items")).toMatchObject({
        type: "snapshot",
        snapshot: { items: [{ id: "created" }] },
      });
      expect(await snapshot("session-digest.digests")).toMatchObject({
        type: "snapshot",
        snapshot: {
          entries: {
            created: {
              "core:session-title:title": "Original",
              "core:session:workspaceId": "default",
              "core:ui-workspace:workspaceRoots": [folder],
            },
          },
        },
      });
      await db.flush();
      expect(await db.read("SELECT id FROM session_catalog WHERE id = ?", "created")).toEqual([
        { id: "created" },
      ]);
    } finally {
      root.dispose();
      await db.close();
    }
  } finally {
    vi.unstubAllEnvs();
    await modules.close();
  }
});
