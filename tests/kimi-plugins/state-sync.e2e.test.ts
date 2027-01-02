import { describe, expect, it } from "vite-plus/test";
import { serverCalls } from "../helpers/server-calls.ts";

import * as di from "../../packages/di/src/index.ts";
import * as kimiPlugins from "../../packages/kimi-plugins/src/index.ts";
import * as kimiPluginsSetups from "../../packages/kimi-plugins/src/setups.ts";
import * as rpc from "../../packages/rpc/src/index.ts";
import * as sqlite from "../../packages/sqlite/src/index.ts";
import * as stateSync from "../../packages/state-sync/src/index.ts";
import * as stream from "../../packages/stream/src/index.ts";
import * as transport from "../../packages/transport/src/index.ts";
describe("kimi-plugins state-sync handlers", () => {
  it("streams valid snapshots for summaries and marketplaceConfig", async () => {

    const root = di.Scope.createRoot();
    try {
      root.provideAll([
        di.createDescriptor(sqlite.SqliteService, { path: ":memory:" }),
        [transport.ServerTransport, transport.RootServerTransport],
        rpc.RpcServerService,
        stream.StreamServerService,
        stateSync.StateSyncServerService,
        kimiPlugins.KimiPluginRegistry,
      ]);
      root.setup(() => {
        kimiPluginsSetups.useKimiPluginsStateSync();
      });
      await root.ready();

      const calls = serverCalls(root.get(transport.ServerTransport));
      const readSnapshot = async (route: string) => {
        const iter = calls.handleStream(route, [], undefined)[Symbol.asyncIterator]();
        const first = await iter.next();
        await iter.return?.();
        return first.value;
      };

      const summariesSnap = await readSnapshot("stream:state-sync:kimiPlugins.summaries");
      expect(summariesSnap).toMatchObject({ type: "snapshot", snapshot: { value: {} } });

      const configSnap = await readSnapshot("stream:state-sync:kimiPlugins.marketplaceConfig");
      expect(configSnap).toMatchObject({
        type: "snapshot",
        snapshot: {
          value: { marketplaceUrl: expect.any(String), autoUpdate: expect.any(Boolean) },
        },
      });
    } finally {
      root.dispose();
    }
});
});
