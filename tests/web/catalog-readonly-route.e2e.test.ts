import { expect, it } from "vite-plus/test";
import * as web from "../../apps/web/src/server/scope.ts";
import * as identityMod from "../../packages/harness-identity/src/index.ts";
import * as sqlite from "../../packages/sqlite/src/index.ts";
import * as sync from "../../packages/state-sync/src/index.ts";
import type { StateSyncStreamMessage } from "../../packages/state-sync/src/index.ts";
import * as transport from "../../packages/transport/src/index.ts";
import * as catalogs from "../../packages/workspace-catalog/src/index.ts";
import * as handlers from "../../packages/workspace-fs/src/setups.ts";
import { ownerMeta } from "../helpers/access.ts";
import { serverCalls } from "../helpers/server-calls.ts";
import { stubServerEnv } from "../helpers/test-lifecycle.ts";

it("a readonly catalog registration also owns its patch route", async () => {
  stubServerEnv();
  const root = web.createServerScope();
  await root.ready();
  const selfId = root.get(identityMod.HarnessIdentityService).id;
  const database = root.get(sqlite.SqliteService);
  const catalog = root.get(catalogs.WorkspaceCatalog);
  const meta = ownerMeta();
  const server = serverCalls(root.get(transport.ServerTransport), meta);
  const stateSync = root.get(sync.StateSyncServerService);
  const patchRoute = "state-sync:workspaces.items";
  const insert = (id: string) =>
    server.handleCall(patchRoute, [], {
      opId: id,
      ops: [
        {
          type: "insert",
          id,
          beforeId: null,
          item: {
            id,
            name: id,
            executors: [
              {
                folders: [{ $variants: ["core:fs:path", "core:fs:os"], harnessId: selfId, path: "/tmp" }],
              },
            ],
          },
        },
      ],
    });
  const persistedIds = async () => {
    await database.flush();
    return (await database.read<{ id: string }>("SELECT id FROM workspaces ORDER BY position")).map(
      ({ id }) => id,
    );
  };
  const readonly = sync.defineStateSyncContract("workspaces", {
    items: sync.stateSync.array(catalogs.WorkspaceSchema),
  });
  const owner = root.createChild();
  let hostResolutions = 0;
  let reader: AsyncIterator<unknown> | undefined;
  try {
    await expect(insert("before")).resolves.toMatchObject({ opId: "before" });
    expect(await persistedIds()).toEqual(["before"]);
    owner.run(() =>
      stateSync.useHandlers(readonly, {
        items: () => {
          hostResolutions += 1;
          return catalog.host;
        },
      }),
    );
    reader = serverCalls(root.get(transport.ServerTransport), meta)
      .handleStream("/stream/state-sync:workspaces.items", [], undefined)
      [Symbol.asyncIterator]();
    const snapshot = (await reader.next()).value as StateSyncStreamMessage;
    expect(snapshot).toMatchObject({
      type: "snapshot",
      snapshot: { items: [expect.objectContaining({ id: "before" })] },
    });

    await expect(insert("denied")).rejects.toThrow("State-sync path is read-only");
    expect(hostResolutions).toBe(1);
    expect(catalog.items.map(({ id }) => id)).toEqual(["before"]);
    expect(await persistedIds()).toEqual(["before"]);

    const pendingRejected = expect(reader.next()).rejects.toThrow(
      "ServerTransport route retired",
    );
    owner.dispose();
    await pendingRejected;
    await expect(insert("retired")).rejects.toThrow("Unknown call route");
    expect(await persistedIds()).toEqual(["before"]);

    root.setup(handlers.useWorkspaceStateSyncHandlers);
    await expect(insert("after")).resolves.toMatchObject({ opId: "after" });
    expect(await persistedIds()).toEqual(["before", "after"]);
  } finally {
    owner.dispose();
    await reader?.return?.();
    root.dispose();
    await database.close();
  }
}, 20_000);
