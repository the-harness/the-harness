import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { watch } from "reactivity";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { createDescriptor, Scope } from "../../packages/di/src/index.ts";
import { createHarnessRegistry } from "../../packages/gateway/src/index.ts";
import { HarnessIdentityService } from "../../packages/harness-identity/src/index.ts";
import {
  DuplicateHarnessIdentityError,
  HARNESS_IDENTITY_MISMATCH,
  SshHarnessesService,
} from "../../packages/harness-ssh/src/index.ts";
import { StdioHarnessService } from "../../packages/harness-stdio/src/index.ts";
import { SqliteService } from "../../packages/sqlite/src/index.ts";
import {
  RootServerTransport,
  type TransportClient,
} from "../../packages/transport/src/index.ts";

function buildFakeRemoteScript(paths: {
  readonly diPkg: string;
  readonly sqlitePkg: string;
  readonly transportPkg: string;
  readonly rpcPkg: string;
  readonly identityPkg: string;
  readonly identitySetupsPkg: string;
  readonly stdioPkg: string;
}): string {
  return `
import { appendFileSync } from "node:fs";
import { createDescriptor, Scope } from ${JSON.stringify(paths.diPkg)};
import { HarnessIdentityService } from ${JSON.stringify(paths.identityPkg)};
import { useHarnessIdentityRpcHandlers } from ${JSON.stringify(paths.identitySetupsPkg)};
import { serveStdioRuntime } from ${JSON.stringify(paths.stdioPkg)};
import { RpcServerService } from ${JSON.stringify(paths.rpcPkg)};
import { SqliteService } from ${JSON.stringify(paths.sqlitePkg)};
import { RootServerTransport, ServerTransport } from ${JSON.stringify(paths.transportPkg)};

const dbPath = process.argv[2];
const logPath = process.argv[3];
const scope = Scope.createRoot({ id: "fake-remote-harness" });
scope.provideAll([
  [ServerTransport, RootServerTransport],
  RpcServerService,
  createDescriptor(SqliteService, { path: dbPath }),
  HarnessIdentityService,
]);
scope.setup(() => {
  useHarnessIdentityRpcHandlers();
});
await scope.ready();

const root = scope.get(ServerTransport);
scope.setup(() => {
  root.useCall("rpc:demo.ping", async () => {
    if (logPath) appendFileSync(logPath, "ping\\n");
    return JSON.stringify({ harnessId: scope.get(HarnessIdentityService).id });
  });
  root.useCall("rpc:demo.crash", async () => {
    setTimeout(() => process.exit(1), 10);
    return JSON.stringify({ crashing: true });
  });
});

serveStdioRuntime(root, {
  onClose: () => {
    scope.dispose();
    process.exit(0);
  },
});
`;
}

async function waitForCondition(predicate: () => boolean, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error("Timed out waiting for condition");
}

describe("stdio verifyConnection and SSH harness identity handshake", () => {
  const dirs: string[] = [];
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()?.();
    }
    await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
  });

  function resolveModuleUrls() {
    return {
      diPkg: new URL("../../packages/di/src/index.ts", import.meta.url).href,
      sqlitePkg: new URL("../../packages/sqlite/src/index.ts", import.meta.url).href,
      transportPkg: new URL("../../packages/transport/src/index.ts", import.meta.url).href,
      rpcPkg: new URL("../../packages/rpc/src/index.ts", import.meta.url).href,
      identityPkg: new URL("../../packages/harness-identity/src/index.ts", import.meta.url).href,
      identitySetupsPkg: new URL("../../packages/harness-identity/src/setups.ts", import.meta.url)
        .href,
      stdioPkg: new URL("../../packages/harness-stdio/src/index.ts", import.meta.url).href,
    };
  }

  it("verifies identity before ready on every spawn including auto-respawn and updates registry on disconnect", async () => {
    const dir = await mkdtemp(join(tmpdir(), "harness-verify-stdio-"));
    dirs.push(dir);
    const serverScriptPath = join(dir, "remote-server.mjs");
    const remoteDbPath = join(dir, "remote.db");
    const pingLogPath = join(dir, "pings.log");
    await writeFile(serverScriptPath, buildFakeRemoteScript(resolveModuleUrls()), "utf8");

    // Pre-create expected id in remote DB by letting first connection establish it, then lock expectedId.
    let expectedId: string | undefined;
    let verifyCount = 0;

    const service = new StdioHarnessService({
      meta: { harnessId: "stdio-verified", name: "Verified", kind: "stdio" },
      command: process.execPath,
      args: [serverScriptPath, remoteDbPath, pingLogPath],
      verifyConnection: async (client) => {
        verifyCount += 1;
        const raw = await client.call("rpc:harnessIdentity.get");
        const parsed = JSON.parse(raw as string) as { harnessId: string };
        if (expectedId === undefined) {
          expectedId = parsed.harnessId;
          return;
        }
        if (parsed.harnessId !== expectedId) {
          throw new Error(
            `${HARNESS_IDENTITY_MISMATCH}: expected '${expectedId}', got '${parsed.harnessId}'`,
          );
        }
      },
    });
    cleanups.push(() => service.dispose());

    const registry = createHarnessRegistry();
    registry.register(service.toRegistration());

    const runtime = (await registry.resolve("stdio-verified")) as TransportClient;
    expect(verifyCount).toBe(1);
    expect(expectedId).toMatch(/^h_/);
    expect(registry.list().find((item) => item.harnessId === "stdio-verified")?.status).toBe(
      "connected",
    );

    const firstPing = await runtime.call("rpc:demo.ping");
    expect(JSON.parse(firstPing as string)).toEqual({ harnessId: expectedId });

    // Crash remote child -> onDisconnect transitions registry entry off "connected".
    await runtime.call("rpc:demo.crash");
    await waitForCondition(
      () => registry.list().find((item) => item.harnessId === "stdio-verified")?.status !== "connected",
    );
    expect(registry.list().find((item) => item.harnessId === "stdio-verified")?.status).toBe("error");

    // Rebuild the remote SQLite DB so the next spawned process generates a brand-new HarnessId.
    await rm(remoteDbPath, { force: true });
    await rm(`${remoteDbPath}-wal`, { force: true });
    await rm(`${remoteDbPath}-shm`, { force: true });

    // Direct call triggers StdioTransportClient auto-respawn: verifyConnection MUST reject before rpc:demo.ping runs!
    await expect(runtime.call("rpc:demo.ping")).rejects.toThrow(HARNESS_IDENTITY_MISMATCH);
    expect(verifyCount).toBe(2);

    const pingLines = (await readFile(pingLogPath, "utf8")).trim().split("\n").filter(Boolean);
    expect(pingLines).toEqual(["ping"]);
  });

  it("probes remote HarnessId before registering SSH harness, rejects duplicates, and blocks identity mismatch on reconnect", async () => {
    const dir = await mkdtemp(join(tmpdir(), "harness-ssh-handshake-"));
    dirs.push(dir);
    const serverScriptPath = join(dir, "remote-server.mjs");
    const fakeBinDir = join(dir, "bin");
    const hostADbPath = join(dir, "host-a.db");
    const hostALogPath = join(dir, "host-a-pings.log");
    const localDbPath = join(dir, "local.db");
    const gatewayDbPath = join(dir, "gateway.db");

    await writeFile(serverScriptPath, buildFakeRemoteScript(resolveModuleUrls()), "utf8");

    // Create a fake `ssh` executable that parses the last argument (remoteCommand) and executes it locally.
    const { mkdir } = await import("node:fs/promises");
    await mkdir(fakeBinDir, { recursive: true });
    const fakeSshPath = join(fakeBinDir, "ssh");
    await writeFile(
      fakeSshPath,
      [
        "#!/bin/sh",
        'eval "cmd=\\${$#}"',
        'exec /bin/sh -c "$cmd"',
      ].join("\n"),
      "utf8",
    );
    await chmod(fakeSshPath, 0o755);

    const previousPath = process.env.PATH ?? "";
    process.env.PATH = `${fakeBinDir}:${previousPath}`;
    cleanups.push(() => {
      process.env.PATH = previousPath;
    });

    // Seed local harness id so we can also test rejecting an SSH target that collides with the local harness.
    const localScope = Scope.createRoot({ id: "local" });
    localScope.provideAll([
      createDescriptor(SqliteService, { path: localDbPath }),
      HarnessIdentityService,
    ]);
    const localIdentity = localScope.get(HarnessIdentityService);
    await localScope.ready();
    const localId = localIdentity.id;
    await localScope.get(SqliteService).close();
    localScope.dispose();

    const gatewayScope = Scope.createRoot({ id: "gateway" });
    gatewayScope.provideAll([
      createDescriptor(SqliteService, { path: gatewayDbPath }),
      SshHarnessesService,
    ]);
    const registry = createHarnessRegistry();
    registry.register({
      meta: { harnessId: localId, name: "Local", kind: "local" },
      resolveRuntime: async () => new RootServerTransport(),
    });
    registry.setDefault(localId);

    const seenHarnessIds: string[] = [];
    const reverseTransportIds: string[] = [];
    const stopWatch = watch(
      registry.catalog,
      (cat) => {
        for (const item of cat.items) seenHarnessIds.push(item.harnessId);
      },
      { immediate: true, flush: "sync" },
    );
    cleanups.push(() => stopWatch());

    const sshHarnesses = gatewayScope.get(SshHarnessesService);
    sshHarnesses.mount(registry, {
      createReverseTransport: (harnessId) => {
        reverseTransportIds.push(harnessId);
        return new RootServerTransport();
      },
    });
    await gatewayScope.ready();
    cleanups.push(async () => {
      await gatewayScope.get(SqliteService).close();
      gatewayScope.dispose();
    });

    const hostACommand = `${JSON.stringify(process.execPath)} ${JSON.stringify(serverScriptPath)} ${JSON.stringify(hostADbPath)} ${JSON.stringify(hostALogPath)}`;
    const localHostCommand = `${JSON.stringify(process.execPath)} ${JSON.stringify(serverScriptPath)} ${JSON.stringify(localDbPath)}`;

    // 1. First add probes HarnessIdentityRpcContract.get() and registers the real remoteId directly (zero pending: entries).
    const added = await sshHarnesses.add({
      name: "Host A",
      host: "host-a.example",
      remoteCommand: hostACommand,
    });
    expect(added.harnessId).toMatch(/^h_/);
    expect(seenHarnessIds.some((id) => id.startsWith("pending:"))).toBe(false);
    expect(reverseTransportIds).toEqual([added.harnessId]);
    expect(registry.list().map((item) => item.harnessId)).toContain(added.harnessId);

    const persistedRows = await gatewayScope
      .get(SqliteService)
      .read<{ config_id: string; harness_id: string | null; config: string }>(
        "SELECT config_id, harness_id, config FROM ssh_harnesses",
      );
    expect(persistedRows).toHaveLength(1);
    expect(persistedRows[0]?.harness_id).toBe(added.harnessId);
    expect(persistedRows[0]?.config_id).toBeTruthy();

    // 2. Duplicate remoteId (pointing to the same Host A) is rejected with DuplicateHarnessIdentityError.
    await expect(
      sshHarnesses.add({
        name: "Host A Duplicate",
        host: "host-a-dup.example",
        remoteCommand: hostACommand,
      }),
    ).rejects.toBeInstanceOf(DuplicateHarnessIdentityError);

    // 3. Duplicate of the local harnessId in HarnessRegistry is also rejected.
    await expect(
      sshHarnesses.add({
        name: "Loopback Local",
        host: "localhost",
        remoteCommand: localHostCommand,
      }),
    ).rejects.toBeInstanceOf(DuplicateHarnessIdentityError);

    // 4. Insert an unverified row with harness_id = NULL and restart SshHarnessesService:
    //    only verified rows are mounted lazily; NULL rows never enter HarnessRegistry.
    gatewayScope
      .get(SqliteService)
      .write(
        "INSERT INTO ssh_harnesses (config_id, harness_id, config) VALUES (?, NULL, ?)",
        "unverified-cfg",
        JSON.stringify({ name: "Unverified", host: "unverified.example" }),
      );
    await gatewayScope.get(SqliteService).flush();
    await gatewayScope.get(SqliteService).close();
    gatewayScope.dispose();
    cleanups.pop();

    const restartedScope = Scope.createRoot({ id: "gateway-restarted" });
    restartedScope.provideAll([
      createDescriptor(SqliteService, { path: gatewayDbPath }),
      SshHarnessesService,
    ]);
    const restartedRegistry = createHarnessRegistry();
    const restartedSsh = restartedScope.get(SshHarnessesService);
    restartedSsh.mount(restartedRegistry);
    await restartedScope.ready();
    cleanups.push(async () => {
      await restartedScope.get(SqliteService).close();
      restartedScope.dispose();
    });

    expect(restartedRegistry.list().map((item) => item.harnessId)).toEqual([added.harnessId]);
    expect(restartedRegistry.list()[0]?.status).toBe("idle");

    // 5. Connect to verified SSH harness -> succeeds & status becomes "connected".
    const runtime = (await restartedRegistry.resolve(added.harnessId)) as TransportClient;
    expect(restartedRegistry.list()[0]?.status).toBe("connected");
    const pingRes = await runtime.call("rpc:demo.ping");
    expect(JSON.parse(pingRes as string)).toEqual({ harnessId: added.harnessId });

    // 6. Crash remote child -> status leaves "connected".
    await runtime.call("rpc:demo.crash");
    await waitForCondition(() => restartedRegistry.list()[0]?.status !== "connected");
    expect(restartedRegistry.list()[0]?.status).toBe("error");

    // 7. Wipe remote DB so remote generates a new HarnessId -> reconnect MUST fail with HARNESS_IDENTITY_MISMATCH
    //    and MUST NOT execute business RPCs on the mismatched process.
    await rm(hostADbPath, { force: true });
    await rm(`${hostADbPath}-wal`, { force: true });
    await rm(`${hostADbPath}-shm`, { force: true });

    await expect(restartedRegistry.resolve(added.harnessId)).rejects.toThrow(
      HARNESS_IDENTITY_MISMATCH,
    );
    await expect(runtime.call("rpc:demo.ping")).rejects.toThrow(HARNESS_IDENTITY_MISMATCH);
    expect(restartedRegistry.list()[0]?.status).toBe("error");

    const hostAPings = (await readFile(hostALogPath, "utf8")).trim().split("\n").filter(Boolean);
    expect(hostAPings).toEqual(["ping"]);
  });
});
