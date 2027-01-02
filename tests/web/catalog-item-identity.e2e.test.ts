import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vite-plus/test";
import * as web from "../../apps/web/src/server/scope.ts";
import * as fsMod from "../../packages/fs/src/index.ts";
import * as identityMod from "../../packages/harness-identity/src/index.ts";
import * as sqlite from "../../packages/sqlite/src/index.ts";
import * as transport from "../../packages/transport/src/index.ts";
import * as variantsMod from "../../packages/variants/src/index.ts";
import * as catalogs from "../../packages/workspace-catalog/src/index.ts";
import { ownerMeta } from "../helpers/access.ts";
import { serverCalls } from "../helpers/server-calls.ts";
import { stubServerEnv } from "../helpers/test-lifecycle.ts";

it("keeps a durable catalog intact when a patch changes an item's ID", async () => {
  const directory = mkdtempSync(join(tmpdir(), "harness-catalog-identity-"));
  stubServerEnv({ HARNESS_DATA_DIR: directory });
  try {
    async function close(scope: ReturnType<typeof web.createServerScope>): Promise<void> {
      const db = scope.get(sqlite.SqliteService);
      scope.dispose();
      await db.close();
    }

    const scope = web.createServerScope();
    await scope.ready();
    const selfId = scope.get(identityMod.HarnessIdentityService).id;
    const original = {
      id: "first",
      name: "Original",
      executors: [{ folders: [fsMod.OsFsPath.create({ harnessId: selfId, path: "/tmp" })] }],
    };
    const second = { ...original, id: "second", name: "Second" };
    const renamed = { ...original, name: "Renamed" };
    try {
      const catalog = scope.get(catalogs.WorkspaceCatalog);
      const server = serverCalls(scope.get(transport.ServerTransport), ownerMeta());
      const route = "state-sync:workspaces.items";
      await server.handleCall(route, [], {
        opId: "create",
        ops: [original, second].map((item) => ({
          type: "insert",
          id: item.id,
          beforeId: null,
          item: variantsMod.serializeValue(item),
        })),
      });
      const before = catalog.host.snapshot();

      await expect(
        server.handleCall(route, [], {
          opId: "bad-update",
          ops: [{ type: "update", id: original.id, item: variantsMod.serializeValue(second) }],
        }),
      ).rejects.toThrow("SyncedArray item ID does not match patch ID");
      await expect(
        server.handleCall(route, [], {
          opId: "bad-insert",
          ops: [{ type: "insert", id: "third", beforeId: null, item: variantsMod.serializeValue(second) }],
        }),
      ).rejects.toThrow("SyncedArray item ID does not match patch ID");
      expect(catalog.host.snapshot()).toEqual(before);

      await server.handleCall(route, [], {
        opId: "rename",
        ops: [{ type: "update", id: renamed.id, item: variantsMod.serializeValue(renamed) }],
      });
    } finally {
      await close(scope);
    }

    const reopened = web.createServerScope();
    await reopened.ready();
    try {
      expect(reopened.get(catalogs.WorkspaceCatalog).items).toEqual([renamed, second]);
    } finally {
      await close(reopened);
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
