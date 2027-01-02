import { expect, it } from "vite-plus/test";
import { serverCalls } from "../helpers/server-calls.ts";

import * as di from "../../packages/di/src/index.ts";
import * as rpc from "../../packages/rpc/src/index.ts";
import { z } from "zod";
import * as sync from "../../packages/state-sync/src/index.ts";
import * as stream from "../../packages/stream/src/index.ts";
import * as transport from "../../packages/transport/src/index.ts";
it("rejects a write resolving to a retired StateSync array host", async () => {

  const server = di.Scope.createRoot();
  try {
    server.provideAll([
      [transport.ServerTransport, transport.RootServerTransport],
      rpc.RpcServerService,
      stream.StreamServerService,
      sync.StateSyncServerService,
    ]);
    const contract = sync.defineStateSyncContract("retired", {
      items: sync.stateSync.array(z.object({ id: z.string() }), { writable: true }),
    });
    const retired = server.createChild();
    const oldHost = retired.run(() => new sync.SyncedArrayHost([{ id: "old" }]));
    let host = oldHost;
    server.run(() => {
      server.get(sync.StateSyncServerService).useHandlers(contract, { items: () => host });
    });
    const call = serverCalls(server.get(transport.ServerTransport));
    const patch = {
      opId: "append",
      ops: [{ type: "insert", id: "new", beforeId: null, item: { id: "new" } }],
    };

    await expect(
      call.handleCall("state-sync:retired.items", [], { opId: "empty", ops: [] }),
    ).resolves.toEqual({ rev: 0, opId: "empty", ops: [] });
    retired.dispose();
    await expect(call.handleCall("state-sync:retired.items", [], patch)).rejects.toThrow(
      "SyncedArrayHost is disposed",
    );
    expect(oldHost.items).toEqual([{ id: "old" }]);

    host = server.run(() => new sync.SyncedArrayHost([{ id: "replacement" }]));
    await expect(call.handleCall("state-sync:retired.items", [], patch)).resolves.toMatchObject({
      rev: 1,
      opId: "append",
    });
    expect(host.items).toEqual([{ id: "replacement" }, { id: "new" }]);
  } finally {
    server.dispose();
  }
});
