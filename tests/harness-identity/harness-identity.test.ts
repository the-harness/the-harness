import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { createDescriptor, Scope } from "../../packages/di/src/index.ts";
import { HarnessIdentityService } from "../../packages/harness-identity/src/index.ts";
import { HarnessIdentityRpcContract } from "../../packages/harness-identity/src/contract.ts";
import { useHarnessIdentityRpcHandlers } from "../../packages/harness-identity/src/setups.ts";
import { RpcClientService, RpcServerService } from "../../packages/rpc/src/index.ts";
import { SqliteService } from "../../packages/sqlite/src/index.ts";
import {
  dispatchServerCall,
  dispatchServerStream,
  RootServerTransport,
  ServerTransport,
  TransportClient,
  type TransportCallOptions,
} from "../../packages/transport/src/index.ts";

class InMemoryTransportClient extends TransportClient {
  private readonly server: RootServerTransport;

  constructor(server: RootServerTransport) {
    super();
    this.server = server;
  }

  override call(route: string, options?: TransportCallOptions) {
    return dispatchServerCall(this.server, route, options);
  }

  override stream(route: string, options?: TransportCallOptions) {
    return dispatchServerStream(this.server, route, options);
  }
}

describe("HarnessIdentityService", () => {
  const dirs: string[] = [];

  afterEach(async () => {
    await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
  });

  it("generates a persistent h_<uuid> id once and reloads the same id across restarts and borrowed databases", async () => {
    const dir = await mkdtemp(join(tmpdir(), "harness-identity-"));
    dirs.push(dir);
    const dbPath = join(dir, "harness.db");

    const firstScope = Scope.createRoot({ id: "first" });
    firstScope.provideAll([
      createDescriptor(SqliteService, { path: dbPath }),
      HarnessIdentityService,
    ]);
    const firstIdentity = firstScope.get(HarnessIdentityService);
    expect(() => firstIdentity.id).toThrow("HarnessIdentityService is not initialized");
    await firstScope.ready();
    const firstId = firstIdentity.id;
    expect(firstId).toMatch(/^h_[0-9a-f-]{36}$/i);

    // Borrowed database scope (mirrors apps/web/server.ts -> apps/web/src/server/scope.ts).
    const borrowedScope = Scope.createRoot({ id: "borrowed" });
    borrowedScope.provideAll([
      createDescriptor(SqliteService, { source: firstScope.get(SqliteService) }),
      HarnessIdentityService,
    ]);
    const borrowedIdentity = borrowedScope.get(HarnessIdentityService);
    await borrowedScope.ready();
    expect(borrowedIdentity.id).toBe(firstId);
    borrowedScope.dispose();

    await firstScope.get(SqliteService).close();
    firstScope.dispose();

    // Fresh process/scope against the same SQLite file loads the persisted id.
    const restartedScope = Scope.createRoot({ id: "restarted" });
    restartedScope.provideAll([
      createDescriptor(SqliteService, { path: dbPath }),
      HarnessIdentityService,
    ]);
    const restartedIdentity = restartedScope.get(HarnessIdentityService);
    await restartedScope.ready();
    expect(restartedIdentity.id).toBe(firstId);
    await restartedScope.get(SqliteService).close();
    restartedScope.dispose();
  });

  it("serves HarnessIdentityRpcContract.get via useHarnessIdentityRpcHandlers", async () => {
    const serverScope = Scope.createRoot({ id: "server" });
    serverScope.provideAll([
      [ServerTransport, RootServerTransport],
      RpcServerService,
      createDescriptor(SqliteService, { path: ":memory:" }),
      HarnessIdentityService,
    ]);
    serverScope.setup(() => {
      useHarnessIdentityRpcHandlers();
    });
    await serverScope.ready();

    const clientScope = Scope.createRoot({ id: "client" });
    clientScope.provideAll([
      [
        TransportClient,
        createDescriptor(
          InMemoryTransportClient,
          serverScope.get(ServerTransport) as RootServerTransport,
        ),
      ],
      RpcClientService,
    ]);
    const identityRpc = clientScope.run(() =>
      clientScope.get(RpcClientService).use(HarnessIdentityRpcContract),
    );
    await expect(identityRpc.get()).resolves.toEqual({
      harnessId: serverScope.get(HarnessIdentityService).id,
    });

    clientScope.dispose();
    await serverScope.get(SqliteService).close();
    serverScope.dispose();
  });
});
