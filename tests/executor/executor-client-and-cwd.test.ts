import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { onScopeDispose } from "reactivity";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";
import { brand } from "../../packages/brand/src/index.ts";
import { CwdService } from "../../packages/cwd/src/index.ts";
import { createDescriptor, inject, optionalInject, Scope } from "../../packages/di/src/index.ts";
import {
  ExecutorManager,
  ExecutorTarget,
  ExecutorTargets,
  useExecutorTargets,
  type RemoteExecutorId,
} from "../../packages/executor-manager/src/index.ts";
import { createExecutorRuntime, useExecutorSession } from "../../packages/executor-runtime/src/index.ts";
import { createStdioExecutor } from "../../packages/executor-stdio/src/index.ts";
import type { piFs } from "../../packages/pi-tools/src/executor/index.ts";
import {
  RemotePackageClient,
  type RemotePackageDescriptor,
} from "../../packages/remote-package/src/client.ts";
import { RemotePackageService } from "../../packages/remote-package/src/index.ts";
import { useRemotePackageHandlers } from "../../packages/remote-package/src/setups.ts";
import {
  defineRpcContract,
  rpc,
  RpcClientService,
  RpcServerService,
  type RpcApiClient,
} from "../../packages/rpc/src/index.ts";
import {
  defineStreamContract,
  stream,
  StreamServerService,
} from "../../packages/stream/src/index.ts";
import { ToolCallService } from "../../packages/tool-call/src/index.ts";
import {
  RootServerTransport,
  ServerTransport,
  TransportClient,
  type TransportCallOptions,
  type TransportPayload,
} from "../../packages/transport/src/index.ts";
import { DirectTransportClient } from "../../packages/transport-direct/src/index.ts";

const ProbeRpcContract = defineRpcContract("probe", {
  ping: rpc.call(z.object({ value: z.string() }), z.object({ pong: z.string() })),
  getCwd: rpc.call(z.void(), z.object({ cwd: z.string().optional() })),
});

const ProbeStreamContract = defineStreamContract("probe", {
  seq: stream.channel(z.object({ count: z.number() }), z.object({ n: z.number() })),
});

describe("ExecutorManager persistent clients, CwdService forwarding, and useExecutorTargets", () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()?.();
    }
  });

  it("forwards session CwdService into useExecutorSession module child scopes", async () => {
    const mod = {
      setup() {
        useExecutorSession(() => {
          const cwd = optionalInject(CwdService)?.cwd;
          inject(RpcServerService).useHandlers(ProbeRpcContract, {
            ping: async ({ value }) => ({ pong: `${cwd ?? "none"}:${value}` }),
            getCwd: async () => ({ cwd }),
          });
        });
      },
    };

    const runtime = await createExecutorRuntime({
      scopeId: "cwd-forward-runtime",
      services: [
        [TransportClient, createDescriptor(DirectTransportClient, new RootServerTransport())],
        RpcClientService,
        createDescriptor(RemotePackageClient, {
          loader: {
            loadCached: async <T>() => mod as T,
            loadBundle: async () => {
              throw new Error("Expected cached module");
            },
          },
        }),
      ],
    });
    cleanups.push(() => runtime.dispose());

    const hostScope = Scope.createRoot({ id: "cwd-forward-host" });
    cleanups.push(() => hostScope.dispose());
    hostScope.provideAll([ExecutorManager]);
    await hostScope.ready();

    const manager = hostScope.get(ExecutorManager);
    const workerId = brand<RemoteExecutorId>("cwd-worker");
    manager.register(runtime.toRegistration(workerId));
    await manager.load(workerId, { id: "probe-cwd", revision: "v1" });

    const controllerA = new AbortController();
    const controllerB = new AbortController();
    cleanups.push(() => controllerA.abort(), () => controllerB.abort());

    const iterA = manager.openSession(workerId, controllerA.signal, { cwd: "/srv/alpha" })[
      Symbol.asyncIterator
    ]();
    const iterB = manager.openSession(workerId, controllerB.signal, { cwd: "/srv/beta" })[
      Symbol.asyncIterator
    ]();
    cleanups.push(
      () => void iterA.return?.(),
      () => void iterB.return?.(),
    );
    const [stepA, stepB] = await Promise.all([iterA.next(), iterB.next()]);
    expect(stepA.done).toBe(false);
    expect(stepB.done).toBe(false);

    const sessionA = hostScope.createChild({ id: "session-a" });
    const sessionB = hostScope.createChild({ id: "session-b" });
    sessionA.provideAll([[TransportClient, stepA.value!], RpcClientService]);
    sessionB.provideAll([[TransportClient, stepB.value!], RpcClientService]);
    cleanups.push(() => sessionA.dispose(), () => sessionB.dispose());
    await Promise.all([sessionA.ready(), sessionB.ready()]);

    const clientA = sessionA.run(() => inject(RpcClientService).use(ProbeRpcContract));
    const clientB = sessionB.run(() => inject(RpcClientService).use(ProbeRpcContract));

    const { signal } = new AbortController();
    expect(await clientA.getCwd(undefined, signal)).toEqual({ cwd: "/srv/alpha" });
    expect(await clientB.getCwd(undefined, signal)).toEqual({ cwd: "/srv/beta" });
  });

  it("shares @harness/cwd identity across dynamically bundled @harness/pi-tools/executor over stdio", async () => {
    const tempRoot = await mkdtemp(join(tmpdir(), "harness-cwd-stdio-"));
    cleanups.push(() => rm(tempRoot, { recursive: true, force: true }));
    const sessionDir = join(tempRoot, "bound-workspace");
    await mkdir(sessionDir, { recursive: true });
    await writeFile(join(sessionDir, "greeting.txt"), "hello-from-bound-cwd\n", "utf-8");

    const repoRoot = fileURLToPath(new URL("../../", import.meta.url));
    const executorStdioEntry = new URL("../../packages/executor-stdio/src/index.ts", import.meta.url)
      .href;
    const childScript = `
      import { serveExecutorStdio } from ${JSON.stringify(executorStdioEntry)};
      const runtime = await serveExecutorStdio({ scopeId: "stdio-cwd-worker" });
      process.on("SIGTERM", () => {
        runtime.dispose();
        process.exit(0);
      });
    `;

    const hostScope = Scope.createRoot({ id: "stdio-cwd-host" });
    cleanups.push(() => hostScope.dispose());
    hostScope.provideAll([
      [ServerTransport, RootServerTransport],
      RpcServerService,
      RemotePackageService,
      ExecutorManager,
    ]);
    hostScope.setup(() => {
      useRemotePackageHandlers();
    });
    await hostScope.ready();

    cleanups.push(
      hostScope.get(RemotePackageService).register({
        id: "@harness/pi-tools/executor",
        entry: join(repoRoot, "packages/pi-tools/src/executor/index.ts"),
        revision: "v1",
        root: repoRoot,
      }),
    );

    const manager = hostScope.get(ExecutorManager);
    const workerId = brand<RemoteExecutorId>("stdio-cwd-worker");
    manager.register(
      createStdioExecutor({
        executorId: workerId,
        command: process.execPath,
        args: ["--input-type=module", "-e", childScript],
        reverseServerTransport: hostScope.get(ServerTransport) as RootServerTransport,
      }),
    );

    const sessionScope = hostScope.createChild({ id: "stdio-cwd-session" });
    sessionScope.provideAll([createDescriptor(ExecutorTarget, workerId, sessionDir)]);
    cleanups.push(() => sessionScope.dispose());

    let remotePiFs!: RpcApiClient<typeof piFs>;
    sessionScope.setup(() => {
      useExecutorTargets({ id: "@harness/pi-tools/executor", revision: "v1" }, () => {
        remotePiFs = inject(RpcClientService).use<typeof piFs>("pi-fs");
      });
    });
    await sessionScope.ready();
    const { signal } = new AbortController();

    const readResult = await remotePiFs.read({ path: "@greeting.txt" }, signal);
    expect(readResult[0]).toMatchObject({ text: "hello-from-bound-cwd\n" });
  });

  it("caches getRpcClient and getStreamClient per connection and invalidates them on disconnect", async () => {
    let generation = 0;
    const modSetup = vi.fn(() => {
      const gen = ++generation;
      inject(RpcServerService).useHandlers(ProbeRpcContract, {
        ping: async ({ value }) => ({ pong: `g${gen}:${value}` }),
        getCwd: async () => ({ cwd: undefined }),
      });
      inject(StreamServerService).useHandlers(ProbeStreamContract, {
        async *seq({ count }) {
          for (let i = 1; i <= count; i++) {
            yield { n: gen * 10 + i };
          }
        },
      });
    });

    const createRuntime = async () => {
      const runtime = await createExecutorRuntime({
        scopeId: `client-cache-runtime-${generation + 1}`,
        services: [
          [TransportClient, createDescriptor(DirectTransportClient, new RootServerTransport())],
          RpcClientService,
          createDescriptor(RemotePackageClient, {
            loader: {
              loadCached: async <T>() => ({ setup: modSetup }) as T,
              loadBundle: async () => {
                throw new Error("Expected cached module");
              },
            },
          }),
        ],
      });
      cleanups.push(() => runtime.dispose());
      return runtime;
    };

    let currentRuntime = await createRuntime();

    class SwitchableTransport extends TransportClient {
      private readonly inner = new DirectTransportClient(currentRuntime.serverTransport);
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

    const hostScope = Scope.createRoot({ id: "client-cache-host" });
    cleanups.push(() => hostScope.dispose());
    hostScope.provideAll([ExecutorManager]);
    await hostScope.ready();

    const manager = hostScope.get(ExecutorManager);
    const execId = brand<RemoteExecutorId>("persistent-worker");
    let disconnectListener: ((error?: string) => void) | undefined;
    manager.register({
      executorId: execId,
      transport: SwitchableTransport,
      onDisconnect(_transport, listener) {
        disconnectListener = listener;
        return () => {
          if (disconnectListener === listener) disconnectListener = undefined;
        };
      },
    });

    const modDesc: RemotePackageDescriptor = { id: "probe-root", revision: "v1" };
    const rpc1 = await manager.getRpcClient(execId, ProbeRpcContract, modDesc);
    const rpc2 = await manager.getRpcClient(execId, ProbeRpcContract, modDesc);
    expect(rpc2).toBe(rpc1);
    expect(modSetup).toHaveBeenCalledTimes(1);

    const stream1 = await manager.getStreamClient(execId, ProbeStreamContract, modDesc);
    const stream2 = await manager.getStreamClient(execId, ProbeStreamContract);
    expect(stream2).toBe(stream1);
    expect(modSetup).toHaveBeenCalledTimes(1);

    const { signal } = new AbortController();
    expect(await rpc1.ping({ value: "one" }, signal)).toEqual({ pong: "g1:one" });

    const firstSeq: number[] = [];
    for await (const chunk of stream1.seq({ count: 2 }, signal)) firstSeq.push(chunk.n);
    expect(firstSeq).toEqual([11, 12]);

    // Disconnect invalidates cached clients and aborts stale handles
    disconnectListener?.("connection reset");
    await expect(rpc1.ping({ value: "stale" }, signal)).rejects.toThrow();

    // Next getRpcClient / getStreamClient reconnects and returns fresh clients
    currentRuntime = await createRuntime();
    const rpc3 = await manager.getRpcClient(execId, ProbeRpcContract, modDesc);
    const stream3 = await manager.getStreamClient(execId, ProbeStreamContract, modDesc);
    expect(rpc3).not.toBe(rpc1);
    expect(stream3).not.toBe(stream1);
    expect(modSetup).toHaveBeenCalledTimes(2);
    expect(await rpc3.ping({ value: "two" }, signal)).toEqual({ pong: "g2:two" });

    const secondSeq: number[] = [];
    for await (const chunk of stream3.seq({ count: 2 }, signal)) secondSeq.push(chunk.n);
    expect(secondSeq).toEqual([21, 22]);

    await expect(
      manager.getRpcClient(brand<RemoteExecutorId>("unknown"), ProbeRpcContract),
    ).rejects.toThrow("is not registered");
  });

  it("provides singular ExecutorTarget into every child scope in useExecutorTargets (1 and 2+ targets)", async () => {
    const runtimeA = await createExecutorRuntime({ scopeId: "target-a" });
    const runtimeB = await createExecutorRuntime({ scopeId: "target-b" });
    cleanups.push(() => runtimeA.dispose(), () => runtimeB.dispose());

    const hostScope = Scope.createRoot({ id: "targets-host" });
    cleanups.push(() => hostScope.dispose());
    hostScope.provideAll([ExecutorManager]);
    await hostScope.ready();

    const manager = hostScope.get(ExecutorManager);
    const idA = brand<RemoteExecutorId>("dev-a");
    const idB = brand<RemoteExecutorId>("dev-b");
    manager.register(runtimeA.toRegistration(idA));
    manager.register(runtimeB.toRegistration(idB));

    const multiSession = hostScope.createChild({ id: "multi-target-session" });
    multiSession.provideAll([
      ToolCallService,
      createDescriptor(ExecutorTargets, [
        new ExecutorTarget("local", "/work/local", "local"),
        new ExecutorTarget(idA, "/work/a", "dev_a"),
        new ExecutorTarget(idB, "/work/b", "dev_b"),
      ]),
    ]);
    cleanups.push(() => multiSession.dispose());

    const seenMulti: Array<{ executorId: string; cwd: string; prefix?: string }> = [];
    multiSession.setup(() => {
      useExecutorTargets({ id: "test-mod", revision: "v1" }, () => {
        const target = inject(ExecutorTarget);
        seenMulti.push({
          executorId: target.executorId,
          cwd: target.cwd,
          prefix: target.prefix,
        });
      });
    });
    await multiSession.ready();

    expect(seenMulti).toEqual([
      { executorId: "local", cwd: "/work/local", prefix: "local" },
      { executorId: "dev-a", cwd: "/work/a", prefix: "dev_a" },
      { executorId: "dev-b", cwd: "/work/b", prefix: "dev_b" },
    ]);

    const singleViaPlural = hostScope.createChild({ id: "single-plural-session" });
    singleViaPlural.provideAll([
      ToolCallService,
      createDescriptor(ExecutorTargets, [new ExecutorTarget(idA, "/only/a", "only")]),
    ]);
    cleanups.push(() => singleViaPlural.dispose());

    const seenSingle: Array<{ executorId: string; cwd: string; prefix?: string }> = [];
    singleViaPlural.setup(() => {
      useExecutorTargets({ id: "test-mod", revision: "v1" }, () => {
        const target = inject(ExecutorTarget);
        seenSingle.push({
          executorId: target.executorId,
          cwd: target.cwd,
          prefix: target.prefix,
        });
      });
    });
    await singleViaPlural.ready();

    expect(seenSingle).toEqual([{ executorId: "dev-a", cwd: "/only/a", prefix: "only" }]);
  });
});
