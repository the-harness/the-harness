import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { onScopeDispose } from "reactivity";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { createDescriptor, Scope } from "../../packages/di/src/index.ts";
import {
  ExecutorManager,
  FS_EXECUTOR_MODULE,
  useExecutorOsFsProvider,
  type RemoteExecutorId,
} from "../../packages/executor-manager/src/index.ts";
import { createExecutorRuntime } from "../../packages/executor-runtime/src/index.ts";
import { createStdioExecutor } from "../../packages/executor-stdio/src/index.ts";
import {
  FsAlreadyExistsError,
  FsConflictError,
  FsCrossTargetError,
  FsError,
  FsInvalidPathError,
  FsNotFoundError,
  FsOfflineError,
  FsService,
  FsUnsupportedError,
  OsFsPath,
  type FsCapabilities,
  type FsErrorReason,
  type FsExecutorId,
  type FsWatchEvent,
} from "../../packages/fs/src/index.ts";
import * as fsExecutorModule from "../../packages/fs-node/src/executor/index.ts";
import { NodeFsService } from "../../packages/fs-node/src/index.ts";
import { useLocalOsFsProvider } from "../../packages/fs-node/src/setups.ts";
import { HarnessIdentityService } from "../../packages/harness-identity/src/index.ts";
import type { HarnessId } from "../../packages/harness-identity/src/types.ts";
import {
  RemotePackageClient,
  type RemotePackageDescriptor,
} from "../../packages/remote-package/src/client.ts";
import { RemotePackageService } from "../../packages/remote-package/src/index.ts";
import { useRemotePackageHandlers } from "../../packages/remote-package/src/setups.ts";
import { RpcClientService, RpcServerService } from "../../packages/rpc/src/index.ts";
import { SqliteService } from "../../packages/sqlite/src/index.ts";
import {
  RootServerTransport,
  ServerTransport,
  TransportClient,
  type TransportCallOptions,
  type TransportPayload,
} from "../../packages/transport/src/index.ts";
import { DirectTransportClient } from "../../packages/transport-direct/src/index.ts";

const IS_WIN32 = process.platform === "win32";

async function collectStream(stream: ReadableStream<Uint8Array>): Promise<string> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf-8");
}

function textStream(text: string): ReadableStream<Uint8Array> {
  const bytes = new TextEncoder().encode(text);
  return new ReadableStream({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  });
}

function expectCapabilities(
  caps: FsCapabilities,
  expected: { read: boolean; write: boolean; watch: boolean; listDir: boolean },
) {
  expect(caps).toEqual(expected);
}

const OFFLINE_CAPS = { read: false, write: false, watch: false, listDir: false };
const FULL_CAPS = { read: true, write: true, watch: true, listDir: true };

async function expectFsErrorReason<T extends FsErrorReason>(
  promise: Promise<unknown>,
  ReasonCtor: abstract new (...args: never[]) => T,
): Promise<T> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(FsError);
    const fsError = error as FsError;
    expect(fsError.reason).toBeInstanceOf(ReasonCtor);
    return fsError.reason as T;
  }
  throw new Error(`Expected promise to reject with FsError(${ReasonCtor.name})`);
}

describe("ExecutorOsFsProvider", () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()?.();
    }
  });

  async function createFsWorkerRuntime(scopeId: string, supportsFs = true) {
    const runtime = await createExecutorRuntime({
      scopeId,
      services: [
        [TransportClient, createDescriptor(DirectTransportClient, new RootServerTransport())],
        RpcClientService,
        createDescriptor(RemotePackageClient, {
          loader: {
            loadCached: async <T>(descriptor: RemotePackageDescriptor) => {
              if (supportsFs && descriptor.id === FS_EXECUTOR_MODULE.id) {
                return fsExecutorModule as T;
              }
              throw new Error(`Unknown remote package: ${descriptor.id}`);
            },
            loadBundle: async () => {
              throw new Error("Expected cached module");
            },
          },
        }),
      ],
    });
    cleanups.push(() => runtime.dispose());
    return runtime;
  }

  async function createHarnessHost() {
    const hostScope = Scope.createRoot({ id: `fs-host-${crypto.randomUUID()}` });
    cleanups.push(() => hostScope.dispose());
    hostScope.provideAll([
      createDescriptor(SqliteService, { path: ":memory:" }),
      HarnessIdentityService,
      NodeFsService,
      FsService,
      ExecutorManager,
    ]);
    hostScope.setup(() => {
      useLocalOsFsProvider();
      useExecutorOsFsProvider();
    });
    await hostScope.ready();
    return {
      hostScope,
      selfId: hostScope.get(HarnessIdentityService).id,
      fs: hostScope.get(FsService),
      executors: hostScope.get(ExecutorManager),
    };
  }

  it("checks capabilities without implicit connect and maps offline, not-found, and unsupported reasons", async () => {
    const { selfId, fs, executors } = await createHarnessHost();
    const idleRuntime = await createFsWorkerRuntime("idle-worker", true);
    const computeRuntime = await createFsWorkerRuntime("compute-worker", false);

    const idleId = "idle-exec" as RemoteExecutorId;
    const offlineId = "offline-exec" as RemoteExecutorId;
    const computeId = "compute-exec" as RemoteExecutorId;
    const missingId = "missing-exec" as RemoteExecutorId;

    let idleConnects = 0;
    executors.register({
      executorId: idleId,
      transport: createDescriptor(DirectTransportClient, idleRuntime.serverTransport),
      connect() {
        idleConnects += 1;
      },
    });
    executors.register({
      executorId: offlineId,
      transport: createDescriptor(DirectTransportClient, idleRuntime.serverTransport),
      connect() {
        throw new Error("ssh connection refused");
      },
    });
    executors.register(computeRuntime.toRegistration(computeId));

    const missingPath = OsFsPath.create({
      harnessId: selfId,
      executorId: missingId as FsExecutorId,
      path: "/tmp/a.txt",
    });
    const missingCapsReason = await expectFsErrorReason(
      fs.capabilities(missingPath),
      FsOfflineError,
    );
    expect(missingCapsReason.notFound).toBe(true);
    const missingStatReason = await expectFsErrorReason(fs.stat(missingPath), FsOfflineError);
    expect(missingStatReason.notFound).toBe(true);

    const idlePath = OsFsPath.create({
      harnessId: selfId,
      executorId: idleId as FsExecutorId,
      path: "/tmp/b.txt",
    });
    expectCapabilities(await fs.capabilities(idlePath), OFFLINE_CAPS);
    expect(idleConnects).toBe(0);

    await executors.connect(idleId);
    expect(idleConnects).toBe(1);
    expectCapabilities(await fs.capabilities(idlePath), FULL_CAPS);

    const offlinePath = OsFsPath.create({
      harnessId: selfId,
      executorId: offlineId as FsExecutorId,
      path: "/tmp/c.txt",
    });
    expectCapabilities(await fs.capabilities(offlinePath), OFFLINE_CAPS);
    const offlineStatReason = await expectFsErrorReason(fs.stat(offlinePath), FsOfflineError);
    expect(offlineStatReason.notFound).toBeUndefined();

    const computePath = OsFsPath.create({
      harnessId: selfId,
      executorId: computeId as FsExecutorId,
      path: "/tmp/d.txt",
    });
    await executors.connect(computeId);
    expectCapabilities(await fs.capabilities(computePath), OFFLINE_CAPS);
    await expectFsErrorReason(fs.read(computePath), FsUnsupportedError);

    const foreignPath = OsFsPath.create({
      harnessId: "h_foreign" as HarnessId,
      executorId: idleId as FsExecutorId,
      path: "/tmp/e.txt",
    });
    await expectFsErrorReason(fs.stat(foreignPath), FsUnsupportedError);

    // Mismatched OS syntax is rejected by remote W NodeFsService as FsInvalidPathError
    const wrongOsPath = OsFsPath.create({
      harnessId: selfId,
      executorId: idleId as FsExecutorId,
      path: IS_WIN32 ? "/tmp/wrong-os.txt" : "C:\\tmp\\wrong-os.txt",
    });
    await expectFsErrorReason(fs.stat(wrongOsPath), FsInvalidPathError);
  });

  it("bridges CRUD, conditional write, streams, cross-target rename, and OsFsPath stamping on remote executors", async () => {
    const tempRoot = await mkdtemp(join(tmpdir(), "harness-exec-os-fs-"));
    cleanups.push(() => rm(tempRoot, { recursive: true, force: true }));
    const localDir = join(tempRoot, "local");
    const execADir = join(tempRoot, "exec-a");
    const execBDir = join(tempRoot, "exec-b");
    await mkdir(localDir, { recursive: true });
    await mkdir(execADir, { recursive: true });
    await mkdir(execBDir, { recursive: true });

    const { selfId, fs, executors } = await createHarnessHost();
    const runtimeA = await createFsWorkerRuntime("worker-a", true);
    const runtimeB = await createFsWorkerRuntime("worker-b", true);
    const execA = "exec-a" as RemoteExecutorId;
    const execB = "exec-b" as RemoteExecutorId;
    executors.register(runtimeA.toRegistration(execA));
    executors.register(runtimeB.toRegistration(execB));

    const dirAPath = OsFsPath.create({
      harnessId: selfId,
      executorId: execA as FsExecutorId,
      path: execADir,
    });
    const subPath = dirAPath.join("sub");
    await fs.mkdir(subPath);
    const subStat = await fs.stat(subPath);
    expect(subStat.type).toBe("directory");
    expect(subStat.writable).toBe(true);

    const filePath = subPath.join("hello.txt");
    const createdFile = await fs.write(filePath, new TextEncoder().encode("v1"), {
      create: true,
      overwrite: false,
    });
    expect(createdFile.version).toBeTruthy();

    await expectFsErrorReason(
      fs.write(filePath, new TextEncoder().encode("dup"), { create: true, overwrite: false }),
      FsAlreadyExistsError,
    );

    const dirListing = await fs.readDir(subPath);
    expect(dirListing.entries).toHaveLength(1);
    const entryPath = dirListing.entries[0]!.path as OsFsPath;
    expect(entryPath.equals(filePath)).toBe(true);
    expect(entryPath.harnessId).toBe(selfId);
    expect(entryPath.executorId).toBe(execA);

    const readRes = await fs.read(filePath);
    expect(new TextDecoder().decode(readRes.bytes)).toBe("v1");
    expect(readRes.tooLarge).toBe(false);

    const tooLarge = await fs.read(filePath, { maxBytes: 1 });
    expect(tooLarge.tooLarge).toBe(true);
    expect(tooLarge.bytes.byteLength).toBe(0);

    const fileStat = await fs.stat(filePath);
    expect(fileStat.writable).toBe(true);

    const writeRes = await fs.write(filePath, new TextEncoder().encode("v2"), {
      expectedVersion: readRes.version,
    });
    expect(writeRes.version).not.toBe(readRes.version);

    const conflictReason = await expectFsErrorReason(
      fs.write(filePath, new TextEncoder().encode("stale"), {
        expectedVersion: readRes.version,
      }),
      FsConflictError,
    );
    expect(conflictReason.actualVersion).toBe(writeRes.version);

    // Streams + pre-open not-found decoding
    const streamed = await collectStream(await fs.readStream(filePath));
    expect(streamed).toBe("v2");

    const missingOnA = OsFsPath.create({
      harnessId: selfId,
      executorId: execA as FsExecutorId,
      path: join(execADir, "missing.txt"),
    });
    await expectFsErrorReason(fs.readStream(missingOnA), FsNotFoundError);

    await fs.writeStream(filePath, textStream("streamed-v3"));
    expect(await readFile(filePath.path, "utf-8")).toBe("streamed-v3");

    // Same-executor rename works and stamps OsFsPath
    const renamedTarget = OsFsPath.create({
      harnessId: selfId,
      executorId: execA as FsExecutorId,
      path: join(execADir, "sub", "renamed.txt"),
    });
    const renamed = await fs.rename(filePath, renamedTarget);
    expect((renamed.path as OsFsPath).equals(renamedTarget)).toBe(true);

    // Cross-executor rename -> FsCrossTargetError
    const targetOnB = OsFsPath.create({
      harnessId: selfId,
      executorId: execB as FsExecutorId,
      path: join(execBDir, "moved.txt"),
    });
    const crossExecReason = await expectFsErrorReason(
      fs.rename(renamedTarget, targetOnB),
      FsCrossTargetError,
    );
    expect(crossExecReason.from?.equals(renamedTarget)).toBe(true);
    expect(crossExecReason.to?.equals(targetOnB)).toBe(true);

    // Executor <-> Local rename -> FsCrossTargetError
    const localTarget = OsFsPath.create({
      harnessId: selfId,
      path: join(localDir, "moved.txt"),
    });
    await expectFsErrorReason(fs.rename(renamedTarget, localTarget), FsCrossTargetError);

    // Root delete guard
    const rootPath = OsFsPath.create({
      harnessId: selfId,
      executorId: execA as FsExecutorId,
      path: IS_WIN32 ? "C:\\" : "/",
    });
    await expectFsErrorReason(fs.delete(rootPath), FsInvalidPathError);

    expect(await fs.delete(renamedTarget)).toBe(true);
  });

  it("merges watch streams across multiple executors and reconnects after disconnect", async () => {
    const tempRoot = await mkdtemp(join(tmpdir(), "harness-exec-fs-watch-"));
    cleanups.push(() => rm(tempRoot, { recursive: true, force: true }));
    const dirA = join(tempRoot, "a");
    const dirB = join(tempRoot, "b");
    await mkdir(dirA, { recursive: true });
    await mkdir(dirB, { recursive: true });

    const { selfId, fs, executors } = await createHarnessHost();
    let runtimeA = await createFsWorkerRuntime("watch-a-1", true);
    const runtimeB = await createFsWorkerRuntime("watch-b", true);
    const execA = "watch-exec-a" as RemoteExecutorId;
    const execB = "watch-exec-b" as RemoteExecutorId;

    let disconnectA: ((error?: string) => void) | undefined;
    class SwitchableTransportA extends TransportClient {
      private readonly inner = new DirectTransportClient(runtimeA.serverTransport);
      private disposed = false;
      constructor() {
        super();
        onScopeDispose(() => {
          this.disposed = true;
        });
      }
      override call(route: string, options?: TransportCallOptions): Promise<TransportPayload | void> {
        if (this.disposed) return Promise.reject(new Error("transport disposed"));
        return this.inner.call(route, options);
      }
      override async *stream(
        route: string,
        options?: TransportCallOptions,
      ): AsyncIterable<string | Uint8Array> {
        if (this.disposed) throw new Error("transport disposed");
        yield* this.inner.stream(route, options);
      }
    }

    executors.register({
      executorId: execA,
      transport: SwitchableTransportA,
      onDisconnect(_transport, listener) {
        disconnectA = listener;
        return () => {
          if (disconnectA === listener) disconnectA = undefined;
        };
      },
    });
    executors.register(runtimeB.toRegistration(execB));

    const pathA = OsFsPath.create({
      harnessId: selfId,
      executorId: execA as FsExecutorId,
      path: dirA,
    });
    const pathB = OsFsPath.create({
      harnessId: selfId,
      executorId: execB as FsExecutorId,
      path: dirB,
    });

    // Ensure both executors and their NodeFsService instances are initialized before watching
    await Promise.all([fs.stat(pathA), fs.stat(pathB)]);

    const controller = new AbortController();
    cleanups.push(() => controller.abort());
    const received: FsWatchEvent[] = [];
    const watching = (async () => {
      try {
        for await (const event of fs.watch(
          [
            { path: pathA, recursive: true },
            { path: pathB, recursive: true },
          ],
          controller.signal,
        )) {
          received.push(event);
        }
      } catch (error) {
        if (!controller.signal.aborted) throw error;
      }
    })();

    // Give OS watchers a brief moment to attach, then write in both executor directories
    await new Promise((r) => setTimeout(r, 150));
    await writeFile(join(dirA, "from-a.txt"), "a", "utf-8");
    await writeFile(join(dirB, "from-b.txt"), "b", "utf-8");

    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      const hasA = received.some(
        (e) => e.path instanceof OsFsPath && e.path.executorId === execA && e.path.basename === "from-a.txt",
      );
      const hasB = received.some(
        (e) => e.path instanceof OsFsPath && e.path.executorId === execB && e.path.basename === "from-b.txt",
      );
      if (hasA && hasB) break;
      await new Promise((r) => setTimeout(r, 50));
    }

    controller.abort();
    await watching;

    expect(
      received.some(
        (e) => e.path instanceof OsFsPath && e.path.executorId === execA && e.path.basename === "from-a.txt",
      ),
    ).toBe(true);
    expect(
      received.some(
        (e) => e.path instanceof OsFsPath && e.path.executorId === execB && e.path.basename === "from-b.txt",
      ),
    ).toBe(true);

    // Disconnect execA and verify fresh reconnect works transparently
    disconnectA?.("network drop");
    expectCapabilities(await fs.capabilities(pathA), OFFLINE_CAPS);
    runtimeA = await createFsWorkerRuntime("watch-a-2", true);
    const statAfterReconnect = await fs.stat(
      OsFsPath.create({
        harnessId: selfId,
        executorId: execA as FsExecutorId,
        path: join(dirA, "from-a.txt"),
      }),
    );
    expect(statAfterReconnect.type).toBe("file");

    // Conditional write on an idle (disconnected) executor lazy-connects instead of returning UNSUPPORTED
    const fileOnA = OsFsPath.create({
      harnessId: selfId,
      executorId: execA as FsExecutorId,
      path: join(dirA, "from-a.txt"),
    });
    const beforeDisconnect = await fs.read(fileOnA);
    disconnectA?.("idle sleep");
    expect(executors.executors.get(execA)?.status).not.toBe("connected");
    runtimeA = await createFsWorkerRuntime("watch-a-3", true);
    const updated = await fs.write(fileOnA, new TextEncoder().encode("after-idle-cas"), {
      expectedVersion: beforeDisconnect.version,
    });
    expect(updated.version).toBeTruthy();
    expect(await readFile(join(dirA, "from-a.txt"), "utf-8")).toBe("after-idle-cas");
  });

  it("dynamically bundles and runs @harness/fs-node/executor over stdio executor", async () => {
    const tempRoot = await mkdtemp(join(tmpdir(), "harness-fs-exec-stdio-"));
    cleanups.push(() => rm(tempRoot, { recursive: true, force: true }));
    await writeFile(join(tempRoot, "remote.txt"), "via-stdio-fs-module", "utf-8");

    const repoRoot = fileURLToPath(new URL("../../", import.meta.url));
    const executorStdioEntry = new URL("../../packages/executor-stdio/src/index.ts", import.meta.url)
      .href;
    const childScript = `
      import { serveExecutorStdio } from ${JSON.stringify(executorStdioEntry)};
      const runtime = await serveExecutorStdio({ scopeId: "stdio-fs-worker" });
      process.on("SIGTERM", () => {
        runtime.dispose();
        process.exit(0);
      });
    `;

    const hostScope = Scope.createRoot({ id: "stdio-fs-host" });
    cleanups.push(() => hostScope.dispose());
    hostScope.provideAll([
      createDescriptor(SqliteService, { path: ":memory:" }),
      HarnessIdentityService,
      [ServerTransport, RootServerTransport],
      RpcServerService,
      RemotePackageService,
      NodeFsService,
      FsService,
      ExecutorManager,
    ]);
    hostScope.setup(() => {
      useRemotePackageHandlers();
      useLocalOsFsProvider();
      useExecutorOsFsProvider();
    });
    await hostScope.ready();

    cleanups.push(
      hostScope.get(RemotePackageService).register({
        id: "@harness/fs-node/executor",
        entry: join(repoRoot, "packages/fs-node/src/executor/index.ts"),
        revision: "v1",
        root: repoRoot,
      }),
    );

    const execId = "stdio-fs" as RemoteExecutorId;
    hostScope.get(ExecutorManager).register(
      createStdioExecutor({
        executorId: execId,
        command: process.execPath,
        args: ["--input-type=module", "-e", childScript],
        reverseServerTransport: hostScope.get(ServerTransport) as RootServerTransport,
      }),
    );

    const selfId = hostScope.get(HarnessIdentityService).id;
    const fs = hostScope.get(FsService);
    const target = OsFsPath.create({
      harnessId: selfId,
      executorId: execId as FsExecutorId,
      path: join(tempRoot, "remote.txt"),
    });

    const readRes = await fs.read(target);
    expect(new TextDecoder().decode(readRes.bytes)).toBe("via-stdio-fs-module");
    expect(readRes.version).toBeTruthy();

    await fs.write(target, new TextEncoder().encode("updated-over-stdio"), {
      expectedVersion: readRes.version,
    });
    expect(await readFile(join(tempRoot, "remote.txt"), "utf-8")).toBe("updated-over-stdio");
  });
});
