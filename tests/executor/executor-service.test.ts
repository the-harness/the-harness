import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { brand } from "@harness/brand";
import { z } from "zod";
import { createDescriptor, Scope, inject, onServiceInit } from "../../packages/di/src/index.ts";
import {
  ExecutorService,
  type RemoteExecutorId,
  type ExecutorRegistration,
} from "../../packages/executor-manager/src/index.ts";
import { createExecutorRuntime } from "../../packages/executor-runtime/src/index.ts";
import {
  defineRpcContract,
  rpc,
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
  StreamClientService,
  StreamServerService,
} from "../../packages/stream/src/index.ts";
import { DirectTransportClient } from "../../packages/transport-direct/src/index.ts";
import { shallowRef } from "reactivity";

const EchoRpcContract = defineRpcContract("executor-test", {
  echo: rpc.call(z.object({ text: z.string() }), z.object({ reply: z.string() })),
});

const CounterStreamContract = defineStreamContract("executor-test", {
  ticks: stream.channel(z.object({ count: z.number() }), z.object({ tick: z.number() })),
});

const StatusSyncContract = defineStateSyncContract("executor-test", {
  label: stateSync.value(z.string()),
});

describe("ExecutorService and ExecutorRuntime", () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()?.();
    }
  });

  it("boots an ExecutorRuntime with DI modules and executes RPC, Stream, and StateSync via ExecutorService.scope", async () => {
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
      },
    });
    cleanups.push(() => runtime.dispose());
    expect(initialized).toBe(true);

    const hostScope = Scope.createRoot({ id: "host-scope" });
    cleanups.push(() => hostScope.dispose());
    hostScope.provideAll([ExecutorService]);
    await hostScope.ready();

    const executorService = hostScope.get(ExecutorService);
    const modExecId = brand<RemoteExecutorId>("mod-exec");
    executorService.register(runtime.toRegistration(modExecId));

    expect(executorService.get(modExecId)?.status).toBe("idle");

    const clientScope = await executorService.scope(modExecId);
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
    expect(executorService.get(modExecId)?.status).toBe("connected");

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

  it("deduplicates concurrent resolve calls and updates status on error and disconnect", async () => {
    const runtime = await createExecutorRuntime();
    cleanups.push(() => runtime.dispose());

    const hostScope = Scope.createRoot({ id: "host-lifecycle" });
    cleanups.push(() => hostScope.dispose());
    hostScope.provideAll([ExecutorService]);
    await hostScope.ready();

    const executorService = hostScope.get(ExecutorService);
    let resolveCount = 0;
    let shouldFail = true;
    let disconnectListener: ((error?: string) => void) | undefined;

    const flakyId = brand<RemoteExecutorId>("flaky");
    const registration: ExecutorRegistration = {
      executorId: flakyId,
      transport: createDescriptor(DirectTransportClient, runtime.serverTransport),
      async connect() {
        resolveCount++;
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

    executorService.register(registration);

    // Concurrent failed resolve shares one attempt
    const [r1, r2] = await Promise.allSettled([
      executorService.resolve(flakyId),
      executorService.resolve(flakyId),
    ]);
    expect(r1.status).toBe("rejected");
    expect(r2.status).toBe("rejected");
    expect(resolveCount).toBe(1);
    expect(executorService.get(flakyId)?.status).toBe("error");
    expect(executorService.get(flakyId)?.error).toBe("boom");

    // Retry succeeds
    shouldFail = false;
    await executorService.connect(flakyId);
    expect(resolveCount).toBe(2);
    expect(executorService.get(flakyId)?.status).toBe("connected");
    expect(executorService.get(flakyId)?.error).toBeUndefined();

    // Cached transport does not re-resolve
    await executorService.resolve(flakyId);
    expect(resolveCount).toBe(2);

    // Disconnect clears cached transport and transitions status
    disconnectListener?.("process exited");
    expect(executorService.get(flakyId)?.status).toBe("error");
    expect(executorService.get(flakyId)?.error).toBe("process exited");

    // Next resolve reconnects
    await executorService.resolve(flakyId);
    expect(resolveCount).toBe(3);
    expect(executorService.get(flakyId)?.status).toBe("connected");
  });

  it("rejects in-flight resolve when unregistered and auto-unregisters use() on scope dispose", async () => {
    const hostScope = Scope.createRoot({ id: "host-unregister" });
    cleanups.push(() => hostScope.dispose());
    hostScope.provideAll([ExecutorService]);
    await hostScope.ready();

    const executorService = hostScope.get(ExecutorService);
    const disposed = vi.fn();

    let releaseResolve!: () => void;
    const gate = new Promise<void>((r) => {
      releaseResolve = r;
    });

    const runtime = await createExecutorRuntime();
    cleanups.push(() => runtime.dispose());

    const slowId = brand<RemoteExecutorId>("slow");
    executorService.register({
      executorId: slowId,
      transport: createDescriptor(DirectTransportClient, runtime.serverTransport),
      async connect() {
        await gate;
        throw new Error("should not reach");
      },
      dispose: disposed,
    });

    const pending = executorService.resolve(slowId);
    await executorService.unregister(slowId);
    releaseResolve();

    await expect(pending).rejects.toThrow();
    expect(disposed).toHaveBeenCalledTimes(1);
    expect(executorService.list()).toEqual([]);

    // use() inside child setup unregisters on scope dispose
    const childScope = hostScope.createChild({ id: "child-use" });

    const scopedId = brand<RemoteExecutorId>("scoped");
    const childDisposed = vi.fn();
    childScope.setup(() => {
      executorService.use({
        executorId: scopedId,
        transport: createDescriptor(DirectTransportClient, runtime.serverTransport),
        dispose: childDisposed,
      });
    });
    await childScope.ready();
    expect(executorService.get(scopedId)).toBeDefined();

    childScope.dispose();
    await vi.waitFor(() => {
      expect(executorService.get(scopedId)).toBeUndefined();
      expect(childDisposed).toHaveBeenCalledTimes(1);
    });
  });
});
