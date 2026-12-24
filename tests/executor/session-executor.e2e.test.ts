import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { onScopeDispose } from "reactivity";
import { z } from "zod";
import { brand } from "../../packages/brand/src/index.ts";
import {
  createDescriptor,
  Scope,
  inject,
  onServiceInit,
  useServices,
} from "../../packages/di/src/index.ts";
import { ExecutorManager, type RemoteExecutorId } from "../../packages/executor-manager/src/index.ts";
import {
  createExecutorRuntime,
  useExecutorSession,
  type ExecutorModule,
  type ExecutorRuntimeOptions,
} from "../../packages/executor-runtime/src/index.ts";
import * as pi from "../../packages/pi-tools/src/executor/index.ts";
import {
  RemotePackageClient,
  type RemotePackageDescriptor,
} from "../../packages/remote-package/src/client.ts";
import {
  defineRpcContract,
  rpc,
  RpcClientService,
  RpcServerService,
} from "../../packages/rpc/src/index.ts";
import { SessionExecutorService } from "../../packages/session-executor/src/index.ts";
import { RootServerTransport, TransportClient } from "../../packages/transport/src/index.ts";
import { DirectTransportClient } from "../../packages/transport-direct/src/index.ts";

const worker = brand<RemoteExecutorId>("worker");

const CounterContract = defineRpcContract("session-executor-test", {
  increment: rpc.call(z.object({}), z.object({ value: z.number() })),
});

function counter(scope: Scope) {
  return scope.run(() => inject(RpcClientService).use(CounterContract));
}

describe("SessionExecutorService", () => {
  const cleanups: Array<() => void> = [];

  afterEach(() => {
    while (cleanups.length > 0) cleanups.pop()?.();
  });

  async function createHost(options: ExecutorRuntimeOptions) {
    const runtime = await createExecutorRuntime(options);
    cleanups.push(() => runtime.dispose());
    const root = Scope.createRoot({ id: "session-executor-host" });
    cleanups.push(() => root.dispose());
    root.provideAll([ExecutorManager]);
    await root.ready();
    root.get(ExecutorManager).register(runtime.toRegistration(worker));
    return root;
  }

  async function createSession(root: Scope, id: string) {
    const scope = root.createChild({ id });
    scope.provideAll([SessionExecutorService]);
    await scope.ready();
    return { scope, executor: scope.get(SessionExecutorService) };
  }

  it("deduplicates attachments and isolates counters and disposal for sessions sharing a worker", async () => {
    const disposed: number[] = [];
    class ModuleState {
      sessions = 0;
    }
    class Counter {
      value = 0;
    }
    const mod: ExecutorModule = {
      setup: vi.fn(() => {
        useServices([ModuleState]);
        useExecutorSession(() => {
          const id = ++inject(ModuleState).sessions;
          useServices([Counter]);
          const counter = inject(Counter);
          onScopeDispose(() => disposed.push(id));
          inject(RpcServerService).useHandlers(CounterContract, {
            increment: () => ({ value: ++counter.value }),
          });
        });
      }),
    };
    const root = await createHost({
      services: [
        [TransportClient, createDescriptor(DirectTransportClient, new RootServerTransport())],
        RpcClientService,
        createDescriptor(RemotePackageClient, {
          loader: {
            loadCached: async <T>({ id }: RemotePackageDescriptor) =>
              (id === "counter" ? mod : pi) as T,
            loadBundle: async () => {
              throw new Error("Expected a cached module");
            },
          },
        }),
      ],
    });
    const first = await createSession(root, "first");
    const second = await createSession(root, "second");
    const [a, duplicate] = await Promise.all([
      first.executor.attach(worker),
      first.executor.attach(worker),
    ]);
    expect(duplicate).toBe(a);
    expect(first.executor.get(worker)).toBe(a);
    const executors = root.get(ExecutorManager);
    const descriptor = { id: "counter", revision: "1" };
    await executors.load(worker, descriptor);
    const b = await second.executor.attach(worker);
    await executors.load(worker, descriptor);
    expect(mod.setup).toHaveBeenCalledTimes(1);
    expect(b).not.toBe(a);
    expect(first.executor.localOnly).toBe(false);
    const clientA = counter(a);
    const clientB = counter(b);
    const { signal } = new AbortController();
    expect(await clientA.increment({}, signal)).toEqual({ value: 1 });

    await executors.load(worker, { id: "@harness/pi-tools/executor", revision: "1" });
    const fs = a.run(() => inject(RpcClientService).use<typeof pi.piFs>("pi-fs"));
    const blocks = await fs.read({ path: import.meta.filename }, signal);
    expect(blocks[0]).toMatchObject({ text: expect.stringContaining("CounterContract") });
    expect(await clientA.increment({}, signal)).toEqual({ value: 2 });
    expect(await clientB.increment({}, signal)).toEqual({ value: 1 });

    first.executor.detach(worker);
    expect(first.executor.get(worker)).toBeUndefined();
    expect(first.executor.localOnly).toBe(true);
    expect(second.executor.localOnly).toBe(false);
    await vi.waitFor(() => expect(disposed).toEqual([1]));
    await expect(async () => clientA.increment({}, signal)).rejects.toThrow();
    expect(await clientB.increment({}, signal)).toEqual({ value: 2 });

    second.scope.dispose();
    await vi.waitFor(() => expect(disposed).toEqual([1, 2]));
  });

  it.each(["detach", "dispose", "unregister"] as const)(
    "releases a worker session when %s interrupts attachment initialization",
    async (action) => {
      const started = Promise.withResolvers<void>();
      const gate = Promise.withResolvers<void>();
      const disposed = vi.fn();
      cleanups.push(gate.resolve);
      class SlowService {
        constructor() {
          onScopeDispose(disposed);
          onServiceInit(async () => {
            started.resolve();
            await gate.promise;
          });
        }
      }
      const root = await createHost({
        setup: () => useExecutorSession(() => useServices([SlowService])),
      });
      const session = await createSession(root, "pending");
      const pending = session.executor.attach(worker);
      const result = Promise.allSettled([pending]);
      await started.promise;
      if (action === "detach") session.executor.detach(worker);
      else if (action === "dispose") session.scope.dispose();
      else await root.get(ExecutorManager).unregister(worker);
      expect((await result)[0].status).toBe("rejected");
      expect(disposed).toHaveBeenCalledTimes(1);
      gate.resolve();
      if (action === "detach") {
        expect(session.executor.get(worker)).toBeUndefined();
        const replacement = await session.executor.attach(worker);
        expect(replacement.isDisposed).toBe(false);
        session.executor.detach(worker);
        await vi.waitFor(() => expect(disposed).toHaveBeenCalledTimes(2));
      }
    },
  );
});
