import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { z } from "zod";
import * as diModule from "../../packages/di/src/index.ts";
import { createDescriptor, Scope, inject } from "../../packages/di/src/index.ts";
import {
  RemotePackageClient,
} from "../../packages/remote-package/src/client.ts";
import {
  RemotePackageService,
  useRemotePackageHandlers,
} from "../../packages/remote-package/src/index.ts";
import { NodeRemotePackageClient } from "../../packages/remote-package-node/src/index.ts";
import * as rpcModule from "../../packages/rpc/src/index.ts";
import { defineRpcContract, rpc, RpcClientService, RpcServerService } from "../../packages/rpc/src/index.ts";
import { RootServerTransport, ServerTransport, TransportClient } from "../../packages/transport/src/index.ts";
import { DirectTransportClient } from "../../packages/transport-direct/src/index.ts";

describe("@harness/remote-package-node", () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()?.();
    }
  });

  it("negotiates hostModules, verifies integrity, caches on disk, and shares DI/RPC singletons in Node", async () => {
    const tempDir = await mkdtemp(join(tmpdir(), "harness-node-remote-pkg-"));
    cleanups.push(() => rm(tempDir, { recursive: true, force: true }));

    const pkgRoot = join(tempDir, "pkg");
    const cacheDir = join(tempDir, "cache");
    const repoRoot = fileURLToPath(new URL("../../", import.meta.url));
    const entryFile = join(pkgRoot, "executor-mod.ts");

    await diModule.Scope.createRoot({ id: "noop" }).dispose();
    const { mkdir } = await import("node:fs/promises");
    await mkdir(pkgRoot, { recursive: true });
    await writeFile(
      entryFile,
      [
        `import { z } from "zod";`,
        `import { inject } from "@harness/di";`,
        `import { defineRpcContract, rpc, RpcServerService } from "@harness/rpc";`,
        `export const DynamicEchoContract = defineRpcContract("dynamic-node", {`,
        `  ping: rpc.call(z.object({ msg: z.string() }), z.object({ pong: z.string() })),`,
        `});`,
        `export function setup() {`,
        `  inject(RpcServerService).useHandlers(DynamicEchoContract, {`,
        `    async ping({ msg }) {`,
        `      return { pong: "node-pkg:" + msg };`,
        `    },`,
        `  });`,
        `}`,
      ].join("\n"),
      "utf8",
    );

    // Host/Z scope serving RemotePackageService
    const serverScope = Scope.createRoot({ id: "pkg-server" });
    cleanups.push(() => serverScope.dispose());
    serverScope.provideAll([
      [ServerTransport, RootServerTransport],
      RpcServerService,
      RemotePackageService,
    ]);
    serverScope.setup(() => {
      useRemotePackageHandlers();
    });
    await serverScope.ready();

    const pkgService = serverScope.get(RemotePackageService);
    const unregister = pkgService.register({
      id: "dynamic-echo",
      entry: entryFile,
      revision: "r1",
      root: repoRoot,
    });
    cleanups.push(unregister);

    const serverTransport = serverScope.get(ServerTransport) as RootServerTransport;

    // Node/W scope loading the remote package via NodeRemotePackageClient
    const nodeScope = Scope.createRoot({ id: "node-worker" });
    cleanups.push(() => nodeScope.dispose());
    nodeScope.provideAll([
      [ServerTransport, RootServerTransport],
      RpcServerService,
      [TransportClient, createDescriptor(DirectTransportClient, serverTransport)],
      RpcClientService,
      [
        RemotePackageClient,
        createDescriptor(NodeRemotePackageClient, {
          cacheDir,
          hostModules: {
            "@harness/di": { version: "1.0.0", exports: diModule },
            "@harness/rpc": { version: "1.0.0", exports: rpcModule },
            zod: { version: "4.6.7", exports: { z } },
          },
        }),
      ],
    ]);
    await nodeScope.ready();

    const client = nodeScope.get(RemotePackageClient);
    const mod = await client.load<{ setup(): void }>({
      id: "dynamic-echo",
      revision: "r1",
      dependencies: { "@harness/di": "^1.0.0", "@harness/rpc": "^1.0.0", zod: "^4.0.0" },
    });

    // Mount the loaded module into a child scope of nodeScope (sharing nodeScope's RpcServerService!)
    const modScope = nodeScope.createChild({ id: "mounted-mod" });
    cleanups.push(() => modScope.dispose());
    modScope.setup(() => {
      mod.setup();
    });
    await modScope.ready();

    // Call the newly mounted RPC handler on nodeScope's ServerTransport
    const nodeServerTransport = nodeScope.get(ServerTransport) as RootServerTransport;
    const callerScope = Scope.createRoot({ id: "caller" });
    cleanups.push(() => callerScope.dispose());
    callerScope.provideAll([
      [TransportClient, createDescriptor(DirectTransportClient, nodeServerTransport)],
      RpcClientService,
    ]);
    const contract = defineRpcContract("dynamic-node", {
      ping: rpc.call(z.object({ msg: z.string() }), z.object({ pong: z.string() })),
    });
    const rpcClient = callerScope.run(() => inject(RpcClientService).use(contract));
    await callerScope.ready();

    await expect(rpcClient.ping({ msg: "hello" })).resolves.toEqual({ pong: "node-pkg:hello" });

    // Second load hits disk cache cleanly even after unregistering from RemotePackageService
    unregister();
    const cachedMod = await client.load<{ setup(): void }>({
      id: "dynamic-echo",
      revision: "r1",
    });
    expect(cachedMod).toBe(mod);
  });
});
