import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { brand } from "../../packages/brand/src/index.ts";
import { z } from "zod";
import { createDescriptor, Scope, inject, onServiceInit } from "../../packages/di/src/index.ts";
import {
  ExecutorManager,
  ExecutorTarget,
  useExecutorTargets,
  type RemoteExecutorId,
  type ExecutorRegistration,
} from "../../packages/executor-manager/src/index.ts";
import { createExecutorRuntime, useExecutorSession } from "../../packages/executor-runtime/src/index.ts";
import {
  RemotePackageClient,
  type RemotePackageDescriptor,
} from "../../packages/remote-package/src/client.ts";
import {
  RootServerTransport,
  TransportClient,
  type TransportCallOptions,
  type TransportPayload,
} from "../../packages/transport/src/index.ts";
import {
  defineRpcContract,
  rpc,
  type RpcClient,
  RpcClientService,
  RpcServerService,
} from "../../packages/rpc/src/index.ts";
import {
  defineStateSyncContract,
  stateSync,
  StateSyncClientService,
  StateSyncServerService,
  SyncedValueHost,
} from "../../packages/state-sync/src/index.ts";
import {
  defineStreamContract,
  stream,
  type StreamClient,
  StreamClientService,
  StreamServerService,
} from "../../packages/stream/src/index.ts";
import { SessionExecutorService } from "../../packages/session-executor/src/index.ts";
import { DirectTransportClient } from "../../packages/transport-direct/src/index.ts";
import { onScopeDispose, shallowRef } from "reactivity";

const EchoRpcContract = defineRpcContract("executor-test", {
  echo: rpc.call(z.object({ text: z.string() }), z.object({ reply: z.string() })),
});

const CounterStreamContract = defineStreamContract("executor-test", {
  ticks: stream.channel(z.object({ count: z.number() }), z.object({ tick: z.number() })),
});

const StatusSyncContract = defineStateSyncContract("executor-test", {
  label: stateSync.value(z.string()),
});

describe("ExecutorManager and ExecutorRuntime", () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()?.();
    }
  });

  async function createSession(host: Scope): Promise<SessionExecutorService> {
    const scope = host.createChild();
    scope.provide(SessionExecutorService);
    await scope.ready();
    return scope.get(SessionExecutorService);
  }

  it("boots an ExecutorRuntime with DI modules and executes RPC, Stream, and StateSync via a session attachment", async () => {
    let initialized = false;

    class ModuleService {
      readonly prefix = "mod";
      readonly label = shallowRef("initial");

      constructor() {
        onServiceInit(async () => {
          initialized = true;
        });
      }
    }

    const runtime = await createExecutorRuntime({
      scopeId: "test-exec-runtime",
      services: [ModuleService],
      setup() {
        const mod = inject(ModuleService);
        useExecutorSession(() => {
          inject(RpcServerService).useHandlers(EchoRpcContract, {
            async echo({ text }) {
              return { reply: `${mod.prefix}:${text}` };
            },
          });
          inject(StreamServerService).useHandlers(CounterStreamContract, {
            async *ticks({ count }) {
              for (let i = 1; i <= count; i++) {
                yield { tick: i };
              }
            },
          });
          const labelHost = new SyncedValueHost(mod.label);
          inject(StateSyncServerService).useHandlers(StatusSyncContract, {
            label: () => labelHost,
          });
        });
      },
    });
    cleanups.push(() => runtime.dispose());
    expect(initialized).toBe(true);

    const hostScope = Scope.createRoot({ id: "host-scope" });
    cleanups.push(() => hostScope.dispose());
    hostScope.provideAll([ExecutorManager]);
    await hostScope.ready();

    const manager = hostScope.get(ExecutorManager);
    const modExecId = brand<RemoteExecutorId>("mod-exec");
    manager.register(runtime.toRegistration(modExecId));

    expect(manager.executors.get(modExecId)?.status).toBe("idle");

    const session = await createSession(hostScope);
    const clientScope = await session.attach(modExecId);
    const rpcClient = clientScope.run(() => inject(RpcClientService).use(EchoRpcContract));
    const streamClient = clientScope.run(() =>
      inject(StreamClientService).use(CounterStreamContract),
    );
    const syncClient = clientScope.run(() =>
      inject(StateSyncClientService).use(StatusSyncContract),
    );

    const { signal } = new AbortController();
    const rpcReply = await rpcClient.echo({ text: "hello" }, signal);
    expect(rpcReply).toEqual({ reply: "mod:hello" });
    expect(manager.executors.get(modExecId)?.status).toBe("connected");

    const ticks: number[] = [];
    for await (const item of streamClient.ticks({ count: 3 }, signal)) {
      ticks.push(item.tick);
    }
    expect(ticks).toEqual([1, 2, 3]);

    await vi.waitFor(() => {
      expect(syncClient.label.synced).toBe(true);
      expect(syncClient.label.value).toBe("initial");
    });
  });

  it("deduplicates concurrent connections and updates status on error and disconnect", async () => {
    const runtime = await createExecutorRuntime();
    cleanups.push(() => runtime.dispose());

    const hostScope = Scope.createRoot({ id: "host-lifecycle" });
    cleanups.push(() => hostScope.dispose());
    hostScope.provideAll([ExecutorManager]);
    await hostScope.ready();

    const manager = hostScope.get(ExecutorManager);
    let connectCount = 0;
    let shouldFail = true;
    let disconnectListener: ((error?: string) => void) | undefined;

    const flakyId = brand<RemoteExecutorId>("flaky");
    const registration: ExecutorRegistration = {
      executorId: flakyId,
      transport: createDescriptor(DirectTransportClient, runtime.serverTransport),
      async connect() {
        connectCount++;
        await new Promise((r) => setTimeout(r, 15));
        if (shouldFail) {
          throw new Error("boom");
        }
      },
      onDisconnect(_transport, listener) {
        disconnectListener = listener;
        return () => {
          if (disconnectListener === listener) disconnectListener = undefined;
        };
      },
    };

    manager.register(registration);

    const first = await createSession(hostScope);
    const second = await createSession(hostScope);

    const [r1, r2] = await Promise.allSettled([first.attach(flakyId), second.attach(flakyId)]);
    expect(r1.status).toBe("rejected");
    expect(r2.status).toBe("rejected");
    expect(connectCount).toBe(1);
    expect(manager.executors.get(flakyId)?.status).toBe("error");
    expect(manager.executors.get(flakyId)?.error).toBe("boom");

    // Retry succeeds
    shouldFail = false;
    await first.attach(flakyId);
    expect(connectCount).toBe(2);
    expect(manager.executors.get(flakyId)?.status).toBe("connected");
    expect(manager.executors.get(flakyId)?.error).toBeUndefined();

    // Another session reuses the connection
    await second.attach(flakyId);
    expect(connectCount).toBe(2);

    // Disconnect clears cached transport and transitions status
    disconnectListener?.("process exited");
    await vi.waitFor(() => expect(first.get(flakyId)).toBeUndefined());
    expect(manager.executors.get(flakyId)?.status).toBe("error");
    expect(manager.executors.get(flakyId)?.error).toBe("process exited");

    await first.attach(flakyId);
    expect(connectCount).toBe(3);
    expect(manager.executors.get(flakyId)?.status).toBe("connected");
  });

  it("rejects in-flight attachment when unregistered and auto-unregisters use() on scope dispose", async () => {
    const hostScope = Scope.createRoot({ id: "host-unregister" });
    cleanups.push(() => hostScope.dispose());
    hostScope.provideAll([ExecutorManager]);
    await hostScope.ready();

    const manager = hostScope.get(ExecutorManager);
    const disposed = vi.fn();

    let releaseResolve!: () => void;
    const gate = new Promise<void>((r) => {
      releaseResolve = r;
    });

    const runtime = await createExecutorRuntime();
    cleanups.push(() => runtime.dispose());

    const slowId = brand<RemoteExecutorId>("slow");
    manager.register({
      executorId: slowId,
      transport: createDescriptor(DirectTransportClient, runtime.serverTransport),
      async connect() {
        await gate;
        throw new Error("should not reach");
      },
      dispose: disposed,
    });

    const session = await createSession(hostScope);
    const pending = session.attach(slowId);
    await manager.unregister(slowId);
    releaseResolve();

    await expect(pending).rejects.toThrow();
    expect(disposed).toHaveBeenCalledTimes(1);
    expect(manager.executors.size).toBe(0);

    // use() inside child setup unregisters on scope dispose
    const childScope = hostScope.createChild({ id: "child-use" });

    const scopedId = brand<RemoteExecutorId>("scoped");
    const childDisposed = vi.fn();
    childScope.setup(() => {
      manager.use({
        executorId: scopedId,
        transport: createDescriptor(DirectTransportClient, runtime.serverTransport),
        dispose: childDisposed,
      });
    });
    await childScope.ready();
    expect(manager.executors.get(scopedId)).toBeDefined();

    childScope.dispose();
    await vi.waitFor(() => {
      expect(manager.executors.get(scopedId)).toBeUndefined();
      expect(childDisposed).toHaveBeenCalledTimes(1);
    });
  });

  it("reconnects LazyExecutorTransportClient after remote executor disconnects instead of permanently failing with transport disposed", async () => {
    let sessionsOpened = 0;
    const mod = {
      setup() {
        useExecutorSession(() => {
          const sessionNumber = ++sessionsOpened;
          inject(RpcServerService).useHandlers(EchoRpcContract, {
            async echo({ text }) {
              return { reply: `s${sessionNumber}:${text}` };
            },
          });
          inject(StreamServerService).useHandlers(CounterStreamContract, {
            async *ticks({ count }) {
              for (let i = 1; i <= count; i++) {
                yield { tick: sessionNumber * 10 + i };
              }
            },
          });
        });
      },
    };

    const runtime = await createExecutorRuntime({
      scopeId: "lazy-reconnect-runtime",
      services: [
        [TransportClient, createDescriptor(DirectTransportClient, new RootServerTransport())],
        RpcClientService,
        createDescriptor(RemotePackageClient, {
          loader: {
            loadCached: async <T>(_descriptor: RemotePackageDescriptor) => mod as T,
            loadBundle: async () => {
              throw new Error("Expected cached module");
            },
          },
        }),
      ],
    });
    cleanups.push(() => runtime.dispose());

    // Simulate a transport (like StdioTransportClient) that throws "transport disposed" after disposal.
    class DisposableDirectTransport extends TransportClient {
      private readonly inner = new DirectTransportClient(runtime.serverTransport);
      private disposed = false;
      constructor() {
        super();
        onScopeDispose(() => {
          this.disposed = true;
        });
      }
      override async call(
        route: string,
        options?: TransportCallOptions,
      ): Promise<TransportPayload | void> {
        if (this.disposed) throw new Error("transport disposed");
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

    const hostScope = Scope.createRoot({ id: "host-lazy-reconnect" });
    cleanups.push(() => hostScope.dispose());
    hostScope.provideAll([ExecutorManager]);
    await hostScope.ready();

    const manager = hostScope.get(ExecutorManager);
    const remoteId = brand<RemoteExecutorId>("lazy-remote");
    let connectCount = 0;
    let disconnectListener: ((error?: string) => void) | undefined;

    manager.register({
      executorId: remoteId,
      transport: DisposableDirectTransport,
      connect() {
        connectCount++;
      },
      onDisconnect(_transport, listener) {
        disconnectListener = listener;
        return () => {
          if (disconnectListener === listener) disconnectListener = undefined;
        };
      },
    });

    const sessionScope = hostScope.createChild({ id: "lazy-client-session" });
    sessionScope.provideAll([createDescriptor(ExecutorTarget, remoteId, "/tmp")]);
    cleanups.push(() => sessionScope.dispose());

    let echoClient!: RpcClient<typeof EchoRpcContract>;
    let streamClient!: StreamClient<typeof CounterStreamContract>;
    sessionScope.setup(() => {
      useExecutorTargets({ id: "echo-mod", revision: "v1" }, () => {
        echoClient = inject(RpcClientService).use(EchoRpcContract);
        streamClient = inject(StreamClientService).use(CounterStreamContract);
      });
    });
    await sessionScope.ready();

    const { signal } = new AbortController();
    expect(await echoClient.echo({ text: "before" }, signal)).toEqual({ reply: "s1:before" });
    expect(connectCount).toBe(1);

    // Trigger remote executor disconnect (disposes connection scope & transport).
    disconnectListener?.("ssh exited");
    expect(manager.executors.get(remoteId)?.status).toBe("error");

    // Subsequent RPC & Stream calls must reconnect and open a fresh session cleanly.
    expect(await echoClient.echo({ text: "after" }, signal)).toEqual({ reply: "s2:after" });
    expect(connectCount).toBe(2);
    expect(manager.executors.get(remoteId)?.status).toBe("connected");

    const ticks: number[] = [];
    for await (const item of streamClient.ticks({ count: 2 }, signal)) {
      ticks.push(item.tick);
    }
    expect(ticks).toEqual([21, 22]);
  });
});
