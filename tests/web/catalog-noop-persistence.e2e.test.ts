import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vite-plus/test";
import * as web from "../../apps/web/src/server/scope.ts";
import * as identityMod from "../../packages/harness-identity/src/index.ts";
import * as sqlite from "../../packages/sqlite/src/index.ts";
import type {
  ArrayOp,
  ArraySnapshot,
  ArraySyncFrame,
  StateSyncStreamMessage,
} from "../../packages/state-sync/src/index.ts";
import * as transport from "../../packages/transport/src/index.ts";
import { ownerMeta } from "../helpers/access.ts";
import { serverCalls } from "../helpers/server-calls.ts";
import { stubServerEnv } from "../helpers/test-lifecycle.ts";

type CatalogMessage = StateSyncStreamMessage<ArraySnapshot, ArraySyncFrame>;

const catalogs = [
  {
    table: "workspaces",
    id: "existing",
    name: "Existing",
    folderPath: "/workspace",
  },
];

it.each(catalogs)(
  "acknowledges empty $table changes without rewriting persisted rows",
  async ({ table, id, name, folderPath }) => {
    const directory = mkdtempSync(join(tmpdir(), "harness-catalog-noop-"));
    const path = join(directory, "harness.db");
    stubServerEnv({ HARNESS_DATA_DIR: directory });
    try {
      const root = web.createServerScope();
      await root.ready();
      const selfId = root.get(identityMod.HarnessIdentityService).id;
      const item = {
        id,
        name,
        executors: [{ folders: [{ $variants: ["core:fs:path", "core:fs:os"], harnessId: selfId, path: folderPath }] }],
      };
      const database = root.get(sqlite.SqliteService);
      const meta = ownerMeta();
      const server = serverCalls(root.get(transport.ServerTransport), meta);
      const streamServer = serverCalls(root.get(transport.ServerTransport), meta);
      const patch = (opId: string, op: ArrayOp) =>
        server.handleCall(`state-sync:${table}.items`, [], { opId, ops: [op] });
      const persistedIds = async () => {
        await database.flush();
        return (await database.read<{ id: string }>(`SELECT id FROM ${table}`)).map(({ id }) => id);
      };
      const deletions = async () =>
        (await database.read<{ count: number }>("SELECT COUNT(*) AS count FROM catalog_deletions"))[0];
      try {
        await patch("seed", { type: "insert", id: item.id, beforeId: null, item });
        expect(await persistedIds()).toEqual(["existing"]);
        const schema = new DatabaseSync(path);
        try {
          schema.exec(`
            CREATE TABLE catalog_deletions (id TEXT);
            CREATE TRIGGER track_catalog_deletions AFTER DELETE ON ${table}
            BEGIN
              INSERT INTO catalog_deletions VALUES (OLD.id);
            END
          `);
        } finally {
          schema.close();
        }

        const reader = (
          streamServer.handleStream(
            `/stream/state-sync:${table}.items`,
            [],
            undefined,
          ) as AsyncIterable<CatalogMessage>
        )[Symbol.asyncIterator]();
        try {
          const initialRevision = (await reader.next()).value.snapshot?.rev;
          const ack = { opId: "already-removed", ops: [], rev: initialRevision };
          await expect(
            patch("already-removed", { type: "remove", id: "missing" }),
          ).resolves.toEqual(ack);
          expect((await reader.next()).value.frame).toEqual(ack);
          expect(await persistedIds()).toEqual(["existing"]);
          expect(await deletions()).toEqual({ count: 0 });

          const remove = { type: "remove", id: "existing" } as const;
          await expect(patch("remove-existing", remove)).resolves.toMatchObject({
            opId: "remove-existing",
            ops: [remove],
          });
          expect(await persistedIds()).toEqual([]);
          expect(await deletions()).toEqual({ count: 1 });
        } finally {
          await reader.return?.();
        }
      } finally {
        root.dispose();
        await database.close();
      }
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  },
);
