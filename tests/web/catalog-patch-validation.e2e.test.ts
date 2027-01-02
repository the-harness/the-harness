import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vite-plus/test";
import { brand } from "@harness/brand";
import type { SessionId } from "@harness/session-manager/types";
import * as web from "../../apps/web/src/server/scope.ts";
import * as fsMod from "../../packages/fs/src/index.ts";
import * as identityMod from "../../packages/harness-identity/src/index.ts";
import * as sessions from "../../packages/session-manager/src/index.ts";
import * as sqlite from "../../packages/sqlite/src/index.ts";
import * as transport from "../../packages/transport/src/index.ts";
import * as variantsMod from "../../packages/variants/src/index.ts";
import * as workspaces from "../../packages/workspace-catalog/src/index.ts";
import { ownerMeta } from "../helpers/access.ts";
import { serverCalls } from "../helpers/server-calls.ts";
import { stubServerEnv } from "../helpers/test-lifecycle.ts";

it("rejects invalid catalog values before publishing or storing them", async () => {
  const directory = mkdtempSync(join(tmpdir(), "harness-catalog-validation-"));
  stubServerEnv({ HARNESS_DATA_DIR: directory });
  try {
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
      const server = serverCalls(writer.get(transport.ServerTransport), ownerMeta());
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
    rmSync(directory, { recursive: true, force: true });
  }
});
