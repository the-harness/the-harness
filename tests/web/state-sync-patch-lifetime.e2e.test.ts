import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, it, vi } from "vite-plus/test";
import { createHarnessModules } from "../helpers/harness-modules.ts";
import { loadOwnerAuthority } from "../helpers/owner-authority.ts";

it("sends StateSync patches only while their client scope is active", async () => {
  const modules = await createHarnessModules();
  vi.stubEnv("HARNESS_DATA_DIR", ":memory:");
  vi.stubEnv("HARNESS_SECRET_STORAGE_KEY_FILE", undefined);
  vi.stubEnv("ANTHROPIC_AUTH_TOKEN", undefined);
  vi.stubEnv("DEEPSEEK_API_KEY", undefined);
  try {
    const [web, di, fsMod, gateway, identity, sqlite, stateSync, transport, webTransport, workspaces] =
      await Promise.all([
        modules.load<typeof import("../../apps/web/src/server/scope.ts")>(
          "/apps/web/src/server/scope.ts",
        ),
        modules.load<typeof import("../../packages/di/src/index.ts")>("/packages/di/src/index.ts"),
        modules.load<typeof import("../../packages/fs/src/index.ts")>("/packages/fs/src/index.ts"),
        modules.load<typeof import("../../packages/gateway/src/web.ts")>(
          "/packages/gateway/src/web.ts",
        ),
        modules.load<typeof import("../../packages/harness-identity/src/index.ts")>(
          "/packages/harness-identity/src/index.ts",
        ),
        modules.load<typeof import("../../packages/sqlite/src/index.ts")>(
          "/packages/sqlite/src/index.ts",
        ),
        modules.load<typeof import("../../packages/state-sync/src/index.ts")>(
          "/packages/state-sync/src/index.ts",
        ),
        modules.load<typeof import("../../packages/transport/src/index.ts")>(
          "/packages/transport/src/index.ts",
        ),
        modules.load<typeof import("../../packages/transport-web/src/client.ts")>(
          "/packages/transport-web/src/client.ts",
        ),
        modules.load<typeof import("../../packages/workspace-fs/src/contract.ts")>(
          "/packages/workspace-fs/src/contract.ts",
        ),
      ]);
    const runtime = web.createServerScope();
    await runtime.ready();
    const selfId = runtime.get(identity.HarnessIdentityService).id;
    const database = runtime.get(sqlite.SqliteService);
    const root = di.Scope.createRoot();
    const server = createServer();
    const upgradeStarted = Promise.withResolvers<void>();
    const approveUpgrade = Promise.withResolvers<void>();
    try {
      const ownerAuthority = await loadOwnerAuthority(modules);
      gateway.attachGateway(server, async () => runtime.get(transport.ServerTransport) as never, {
        authenticators: [
          {
            async authenticate() {
              upgradeStarted.resolve();
              await approveUpgrade.promise;
              return { surfaceId: "catalog", authority: ownerAuthority };
            },
          },
        ],
      });
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      vi.stubGlobal("location", {
        protocol: "http:",
        host: `127.0.0.1:${(server.address() as AddressInfo).port}`,
      });
      root.provideAll([
        webTransport.WebTransportConnection,
        [transport.TransportClient, webTransport.WebTransportClient],
        stateSync.StateSyncClientService,
      ]);
      const sync = root.get(stateSync.StateSyncClientService);
      const useClients = () => ({
        catalog: sync.use(workspaces.WorkspaceStateSyncContract).items,
      });
      const workspace = (id: string) => ({
        id: id as never,
        name: id,
        executors: [{ folders: [fsMod.OsFsPath.create({ harnessId: selfId, path: "/tmp" })] }],
      });
      const firstScope = root.createChild();
      const first = firstScope.run(useClients);
      first.catalog.items.push(workspace("retired"));
      await upgradeStarted.promise;
      firstScope.dispose();
      first.catalog.items.push(workspace("written after disposal"));

      const secondScope = root.createChild();
      const second = secondScope.run(useClients);
      second.catalog.items.push(workspace("active"));
      approveUpgrade.resolve();

      await expect
        .poll(async () => {
          await database.flush();
          return await database.read("SELECT id FROM workspaces");
        })
        .toEqual([{ id: "active" }]);
      await expect.poll(() => second.catalog.items.map((item) => item.id)).toEqual(["active"]);
    } finally {
      approveUpgrade.resolve();
      root.dispose();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      runtime.dispose();
      await database.close();
    }
  } finally {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    await modules.close();
  }
});
