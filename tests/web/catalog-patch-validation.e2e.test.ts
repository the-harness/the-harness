import { brand } from "@harness/brand";
import type { SessionId } from "@harness/session-manager/types";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vite-plus/test";
import { createHarnessModules } from "../helpers/harness-modules.ts";
import { serverCalls } from "../helpers/server-calls.ts";
import { createOwnerMeta } from "../helpers/access.ts";

it("rejects invalid catalog values before publishing or storing them", async () => {
  const modules = await createHarnessModules();
  const ownerMeta = await createOwnerMeta(modules.load);
  const directory = mkdtempSync(join(tmpdir(), "harness-catalog-validation-"));
  vi.stubEnv("HARNESS_DATA_DIR", directory);
  vi.stubEnv("HARNESS_SECRET_STORAGE_KEY_FILE", undefined);
  vi.stubEnv("ANTHROPIC_AUTH_TOKEN", undefined);
  vi.stubEnv("DEEPSEEK_API_KEY", undefined);
  try {
    const [web, transport, sessions, workspaces, sqlite, fsMod, identityMod, variantsMod] = await Promise.all([
      modules.load<typeof import("../../apps/web/src/server/scope.ts")>(
        "/apps/web/src/server/scope.ts",
      ),
      modules.load<typeof import("../../packages/transport/src/index.ts")>(
        "/packages/transport/src/index.ts",
      ),
      modules.load<typeof import("../../packages/session-manager/src/index.ts")>(
        "/packages/session-manager/src/index.ts",
      ),
      modules.load<typeof import("../../packages/workspace-catalog/src/index.ts")>(
        "/packages/workspace-catalog/src/index.ts",
      ),
      modules.load<typeof import("../../packages/sqlite/src/index.ts")>(
        "/packages/sqlite/src/index.ts",
      ),
      modules.load<typeof import("../../packages/fs/src/index.ts")>("/packages/fs/src/index.ts"),
      modules.load<typeof import("../../packages/harness-identity/src/index.ts")>(
        "/packages/harness-identity/src/index.ts",
      ),
      modules.load<typeof import("../../packages/variants/src/index.ts")>(
        "/packages/variants/src/index.ts",
      ),
    ]);

    async function close(scope: ReturnType<typeof web.createServerScope>): Promise<void> {
      const database = scope.get(sqlite.SqliteService);
      scope.dispose();
      await database.close();
    }

    const writer = web.createServerScope();
    await writer.ready();
    const selfId = writer.get(identityMod.HarnessIdentityService).id;
    const rootPath = fsMod.OsFsPath.create({ harnessId: selfId, path: directory });
    const workspace = {
      id: "work",
      name: "Workspace",
      executors: [{ folders: [rootPath] }],
    };
    try {
      const server = serverCalls(writer.get(transport.ServerTransport), ownerMeta);
      const route = "state-sync:workspaces.items";
      const host = writer.get(workspaces.WorkspaceCatalog).host;
      await server.handleCall(route, [], {
        opId: "insert",
        ops: [{ type: "insert", id: workspace.id, beforeId: null, item: variantsMod.serializeValue(workspace) }],
      });
      const before = host.snapshot();
      await expect(
        server.handleCall(route, [], {
          opId: "invalid-update",
          ops: [{ type: "update", id: workspace.id, item: { id: workspace.id, name: workspace.name, executors: directory } }],
        }),
      ).rejects.toThrow();
      expect(host.snapshot()).toEqual(before);

      // Sessions only change through the manager's own calls, which validate their input.
      const catalog = writer.get(sessions.SessionManager);
      await server.handleCall("session-digest.init", [], { id: "session", workspaceId: workspace.id });
      await server.handleCall("sessions.create", [], { id: "session", draft: true });
      await server.handleCall("workspaceBrowse.setSessionRoots", [], {
        sessionId: "session",
        roots: [variantsMod.serializeValue(rootPath)],
      });
      catalog.undraft(brand<SessionId>("session"));
      const created = [...catalog.sessions.values()].map((s) => s.id);
      await expect(
        server.handleCall("session-title.rename", [], { id: "session", title: null }),
      ).rejects.toThrow();
      await expect(
        server.handleCall("state-sync:sessions.items", [], {
          opId: "write",
          ops: [{ type: "remove", id: "session" }],
        }),
      ).rejects.toThrow("State-sync path is read-only");
      expect([...catalog.sessions.values()].map((s) => s.id)).toEqual(created);
    } finally {
      await close(writer);
    }

    const reader = web.createServerScope();
    await reader.ready();
    try {
      expect(reader.get(workspaces.WorkspaceCatalog).items).toEqual([workspace]);
      expect([...reader.get(sessions.SessionManager).sessions.values()].map((s) => s.id)).toEqual([
        "session",
      ]);
    } finally {
      await close(reader);
    }
  } finally {
    vi.unstubAllEnvs();
    await modules.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
