import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { brand } from "../../packages/brand/src/index.ts";
import { z } from "zod";
import { Scope, inject } from "../../packages/di/src/index.ts";
import { ExecutorManager, type RemoteExecutorId } from "../../packages/executor-manager/src/index.ts";
import { createStdioExecutor } from "../../packages/executor-stdio/src/index.ts";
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
} from "../../packages/state-sync/src/index.ts";
import {
  defineStreamContract,
  stream,
  StreamClientService,
} from "../../packages/stream/src/index.ts";
import { SessionExecutorService } from "../../packages/session-executor/src/index.ts";
import { RootServerTransport, ServerTransport } from "../../packages/transport/src/index.ts";

const WorkerRpcContract = defineRpcContract("worker", {
  compute: rpc.call(z.object({ value: z.number() }), z.object({ doubled: z.number() })),
  askHost: rpc.call(z.object({ question: z.string() }), z.object({ answer: z.string() })),
});

const WorkerStreamContract = defineStreamContract("worker", {
  chunks: stream.channel(z.object({ count: z.number() }), z.string()),
});

const WorkerSyncContract = defineStateSyncContract("worker", {
  status: stateSync.value(z.string()),
});

const HostReverseRpcContract = defineRpcContract("host", {
  answer: rpc.call(z.object({ question: z.string() }), z.object({ answer: z.string() })),
});

describe("executor stdio end-to-end", () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()?.();
    }
  });

  function buildChildScript(): string {
    const executorStdioEntry = new URL("../../packages/executor-stdio/src/index.ts", import.meta.url)
      .href;
    const executorRuntimeEntry = new URL("../../packages/executor-runtime/src/index.ts", import.meta.url).href;
    const diEntry = new URL("../../packages/di/src/index.ts", import.meta.url).href;
    const rpcEntry = new URL("../../packages/rpc/src/index.ts", import.meta.url).href;
    const streamEntry = new URL("../../packages/stream/src/index.ts", import.meta.url).href;
    const stateSyncEntry = new URL("../../packages/state-sync/src/index.ts", import.meta.url).href;

    return `
      import { z } from "zod";
      import { inject } from ${JSON.stringify(diEntry)};
      import { useExecutorSession } from ${JSON.stringify(executorRuntimeEntry)};
      import {
        serveExecutorStdio,
        StdioExecutorServerService,
      } from ${JSON.stringify(executorStdioEntry)};
      import { defineRpcContract, rpc, RpcServerService } from ${JSON.stringify(rpcEntry)};
      import { defineStreamContract, stream, StreamServerService } from ${JSON.stringify(streamEntry)};
      import {
        defineStateSyncContract,
        stateSync,
        StateSyncServerService,
        SyncedValueHost,
      } from ${JSON.stringify(stateSyncEntry)};

      const WorkerRpcContract = defineRpcContract("worker", {
        compute: rpc.call(z.object({ value: z.number() }), z.object({ doubled: z.number() })),
        askHost: rpc.call(z.object({ question: z.string() }), z.object({ answer: z.string() })),
      });
      const WorkerStreamContract = defineStreamContract("worker", {
        chunks: stream.channel(z.object({ count: z.number() }), z.string()),
      });
      const WorkerSyncContract = defineStateSyncContract("worker", {
        status: stateSync.value(z.string()),
      });

      const runtime = await serveExecutorStdio({
        scopeId: "child-executor",
        setup() {
          const stdioServer = inject(StdioExecutorServerService);
          useExecutorSession(() => {
            inject(RpcServerService).useHandlers(WorkerRpcContract, {
              async compute({ value }) {
                return { doubled: value * 2 };
              },
              async askHost({ question }) {
                const raw = await stdioServer.reverseClient.call("rpc:host.answer", {
                  body: JSON.stringify({ question }),
                });
                return JSON.parse(raw);
              },
            });
            inject(StreamServerService).useHandlers(WorkerStreamContract, {
              async *chunks({ count }) {
                for (let i = 1; i <= count; i++) {
                  yield "item-" + i;
                }
              },
            });
            const statusHost = new SyncedValueHost("ready");
            inject(StateSyncServerService).useHandlers(WorkerSyncContract, {
              status: () => statusHost,
            });
          });
        },
      });

      process.on("SIGTERM", () => {
        runtime.dispose();
        process.exit(0);
      });
    `;
  }

  it("spawns an external stdio executor and serves RPC, Stream, StateSync, and reverse calls", async () => {
    const hostScope = Scope.createRoot({ id: "host-e2e" });
    cleanups.push(() => hostScope.dispose());
    hostScope.provideAll([
      [ServerTransport, RootServerTransport],
      RpcServerService,
      ExecutorManager,
    ]);
    hostScope.setup(() => {
      inject(RpcServerService).useHandlers(HostReverseRpcContract, {
        async answer({ question }) {
          return { answer: `host-ack:${question}` };
        },
      });
    });
    await hostScope.ready();

    const reverseServerTransport = hostScope.get(ServerTransport) as RootServerTransport;
    const manager = hostScope.get(ExecutorManager);
    const workerId = brand<RemoteExecutorId>("worker-1");
    manager.register(
      createStdioExecutor({
        executorId: workerId,
        command: process.execPath,
        args: ["--input-type=module", "-e", buildChildScript()],
        reverseServerTransport,
      }),
    );

    const sessionScope = hostScope.createChild();
    sessionScope.provide(SessionExecutorService);
    await sessionScope.ready();
    const session = sessionScope.get(SessionExecutorService);
    const workerScope = await session.attach(workerId);
    const rpcClient = workerScope.run(() => inject(RpcClientService).use(WorkerRpcContract));
    const streamClient = workerScope.run(() =>
      inject(StreamClientService).use(WorkerStreamContract),
    );
    const syncClient = workerScope.run(() =>
      inject(StateSyncClientService).use(WorkerSyncContract),
    );

    const { signal } = new AbortController();
    await expect(rpcClient.compute({ value: 21 }, signal)).resolves.toEqual({ doubled: 42 });
    expect(manager.executors.get(workerId)?.status).toBe("connected");

    const chunks: string[] = [];
    for await (const chunk of streamClient.chunks({ count: 3 }, signal)) {
      chunks.push(chunk);
    }
    expect(chunks).toEqual(["item-1", "item-2", "item-3"]);

    await vi.waitFor(() => {
      expect(syncClient.status.synced).toBe(true);
      expect(syncClient.status.value).toBe("ready");
    });

    await expect(rpcClient.askHost({ question: "ping" }, signal)).resolves.toEqual({
      answer: "host-ack:ping",
    });

    await manager.unregister(workerId);
    expect(manager.executors.get(workerId)).toBeUndefined();
    await vi.waitFor(() => expect(session.get(workerId)).toBeUndefined());
    await expect(session.attach(workerId)).rejects.toThrow(
      "Executor 'worker-1' is not registered",
    );
  });
});
