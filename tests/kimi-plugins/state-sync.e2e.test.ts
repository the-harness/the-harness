import { describe, expect, it } from "vite-plus/test";
import { createHarnessModules } from "../helpers/harness-modules.ts";
import { serverCalls } from "../helpers/server-calls.ts";

describe("kimi-plugins state-sync handlers", () => {
  it("streams valid snapshots for summaries and marketplaceConfig", async () => {
    const modules = await createHarnessModules();
    try {
      const [di, rpc, sqlite, stream, transport, stateSync, kimiPlugins, kimiPluginsSetups] =
        await Promise.all([
          modules.load<typeof import("../../packages/di/src/index.ts")>("/packages/di/src/index.ts"),
          modules.load<typeof import("../../packages/rpc/src/index.ts")>(
            "/packages/rpc/src/index.ts",
          ),
          modules.load<typeof import("../../packages/sqlite/src/index.ts")>(
            "/packages/sqlite/src/index.ts",
          ),
          modules.load<typeof import("../../packages/stream/src/index.ts")>(
            "/packages/stream/src/index.ts",
          ),
          modules.load<typeof import("../../packages/transport/src/index.ts")>(
            "/packages/transport/src/index.ts",
          ),
          modules.load<typeof import("../../packages/state-sync/src/index.ts")>(
            "/packages/state-sync/src/index.ts",
          ),
          modules.load<typeof import("../../packages/kimi-plugins/src/index.ts")>(
            "/packages/kimi-plugins/src/index.ts",
          ),
          modules.load<typeof import("../../packages/kimi-plugins/src/setups.ts")>(
            "/packages/kimi-plugins/src/setups.ts",
          ),
        ]);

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
    } finally {
      await modules.close();
    }
  });
});
