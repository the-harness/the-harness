import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, it, vi } from "vite-plus/test";
import * as web from "../../apps/web/src/server/scope.ts";
import * as access from "../../packages/access/src/index.ts";
import * as di from "../../packages/di/src/index.ts";
import * as fsMod from "../../packages/fs/src/index.ts";
import * as gateway from "../../packages/gateway/src/web.ts";
import * as identity from "../../packages/harness-identity/src/index.ts";
import * as sqlite from "../../packages/sqlite/src/index.ts";
import * as stateSync from "../../packages/state-sync/src/index.ts";
import * as webTransport from "../../packages/transport-web/src/client.ts";
import * as transport from "../../packages/transport/src/index.ts";
import * as workspaces from "../../packages/workspace-fs/src/contract.ts";
import { stubServerEnv } from "../helpers/test-lifecycle.ts";

it("sends StateSync patches only while their client scope is active", async () => {
  stubServerEnv();
  const runtime = web.createServerScope();
  await runtime.ready();
  const selfId = runtime.get(identity.HarnessIdentityService).id;
  const database = runtime.get(sqlite.SqliteService);
  const root = di.Scope.createRoot();
  const server = createServer();
  const upgradeStarted = Promise.withResolvers<void>();
  const approveUpgrade = Promise.withResolvers<void>();
  try {
    const ownerAuthority = access.AccessAuthority.full(access.OwnerAccessPrincipal.create());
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
    vi.unstubAllGlobals();
  }
});
