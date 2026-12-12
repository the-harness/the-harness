import { afterAll, beforeAll, describe, expect, it, vi } from "vite-plus/test";
import type { StateSyncContract, SyncedRecordHost } from "../../packages/state-sync/src/index.ts";
import type { TransportClient } from "../../packages/transport/src/index.ts";
import { createHarnessModules, type HarnessModules } from "../helpers/harness-modules.ts";
import { serverCalls } from "../helpers/server-calls.ts";

type DiModule = typeof import("../../packages/di/src/index.ts");
type RpcModule = typeof import("../../packages/rpc/src/index.ts");
type StateSyncModule = typeof import("../../packages/state-sync/src/index.ts");
type StreamModule = typeof import("../../packages/stream/src/index.ts");
type TransportModule = typeof import("../../packages/transport/src/index.ts");
type ZodModule = { z: typeof import("zod").z };

let harness: HarnessModules;
let di: DiModule;
let rpc: RpcModule;
let stateSync: StateSyncModule;
let stream: StreamModule;
let transport: TransportModule;
let zod: ZodModule;

beforeAll(async () => {
  harness = await createHarnessModules();
  [di, rpc, stateSync, stream, transport, zod] = await Promise.all([
    harness.load<DiModule>("/packages/di/src/index.ts"),
    harness.load<RpcModule>("/packages/rpc/src/index.ts"),
    harness.load<StateSyncModule>("/packages/state-sync/src/index.ts"),
    harness.load<StreamModule>("/packages/stream/src/index.ts"),
    harness.load<TransportModule>("/packages/transport/src/index.ts"),
    harness.load<ZodModule>("/packages/state-sync/node_modules/zod/index.js"),
  ]);

  MemoryTransport = class extends transport.TransportClient {
    private readonly routes: Routes;
    private readonly scopes: readonly string[];

    constructor(routes: Routes, scopes: readonly string[]) {
      super();
      this.routes = routes;
      this.scopes = scopes;
    }

    override call(
      rawPath: string,
      body?: transport.TransportPayload,
      signal?: AbortSignal,
    ): Promise<transport.TransportPayload | void> {
      const { scope, path } = transport.extractScopedPath([], rawPath);
      this.routes.scopes = scope.length > 0 ? scope : this.scopes;
      return this.routes.request(path, body, signal) as Promise<transport.TransportPayload | void>;
    }

    override stream(
      rawPath: string,
      body?: transport.TransportPayload,
      signal?: AbortSignal,
    ): AsyncIterable<string | Uint8Array> {
      const { scope, path } = transport.extractScopedPath([], rawPath);
      this.routes.scopes = scope.length > 0 ? scope : this.scopes;
      return this.routes.openStream(path, body, signal) as AsyncIterable<string | Uint8Array>;
    }
  };
});

afterAll(async () => {
  await harness.close();
});

interface Routes {
  scopes?: readonly string[];
  request(path: string, body?: unknown, signal?: AbortSignal): Promise<unknown>;
  openStream(path: string, body?: unknown, signal?: AbortSignal): AsyncIterable<unknown>;
}

let MemoryTransport: new (routes: Routes, scopes: readonly string[]) => TransportClient;

async function waitFor(assertion: () => boolean, label: string): Promise<void> {
  for (let i = 0; i < 200; i++) {
    if (assertion()) return;
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
  throw new Error(`timed out waiting for ${label}`);
}

function createServer() {
  const serverScope = di.Scope.createRoot();
  serverScope.provideAll([
    [transport.ServerTransport, transport.RootServerTransport],
    rpc.RpcServerService,
    stream.StreamServerService,
    stateSync.StateSyncServerService,
  ]);
  return {
    serverScope,
    server: serverCalls(serverScope.get(transport.ServerTransport)),
    rpcServer: serverScope.get(rpc.RpcServerService),
    streamServer: serverScope.get(stream.StreamServerService),
    syncServer: serverScope.get(stateSync.StateSyncServerService),
  };
}

function createClientScope(routes: Routes, scopeSegments: readonly string[]) {
  const scope = di.Scope.createRoot();
  scope.provideAll([
    [transport.TransportClient, di.createDescriptor(MemoryTransport, routes, scopeSegments)],
    rpc.RpcClientService,
    stream.StreamClientService,
    stateSync.StateSyncClientService,
  ]);
  return scope;
}

function createHarness(contract: StateSyncContract) {
  const { serverScope, server, syncServer } = createServer();
  const host = serverScope.run(() => new stateSync.SyncedRecordHost<string>())!;
  serverScope.run(() => syncServer.useHandlers(contract, { active: () => host } as never));

  const routes: Routes = {
    async request(path, body, signal) {
      const route = path.replace(/^\/rpc\//, "");
      return await server.handleCall(route, [], body, signal);
    },
    openStream(path, body, signal) {
      return server.handleStream(path, [], body, signal);
    },
  };

  const scope = createClientScope(routes, []);

  return {
    scope,
    routes,
    host,
    client: () =>
      scope.run(() => scope.get(stateSync.StateSyncClientService).use(contract as never)),
    dispose() {
      scope.dispose();
      serverScope.dispose();
    },
  };
}

describe("state-sync record endpoints", () => {
  it("isolates hosts by transport scope", async () => {
    const contract = stateSync.defineStateSyncContract("nightly-scope", {
      active: stateSync.stateSync.record(zod.z.string()),
    });
    const { serverScope, server } = createServer();
    const hosts = new Map<string, SyncedRecordHost<string>>();
    for (const [id, value] of [
      ["one", "first"],
      ["two", "second"],
    ] as const) {
      const child = serverScope.createChild();
      child.provideAll([
        [transport.ServerTransport, serverScope.get(transport.ServerTransport).childScope(id)],
        rpc.RpcServerService,
        stream.StreamServerService,
        stateSync.StateSyncServerService,
      ]);
      const host = child.run(() => new stateSync.SyncedRecordHost<string>([["a", value]]))!;
      hosts.set(id, host);
      child.run(() =>
        child.get(stateSync.StateSyncServerService).useHandlers(contract, { active: () => host }),
      );
    }

    const routes: Routes = {
      request: (path, body, signal) =>
        server.handleCall(path.replace(/^\/rpc\//, ""), ["one"], body, signal),
      openStream: (path, body, signal) => server.handleStream(path, ["one"], body, signal),
    };
    const scope = createClientScope(routes, ["one"]);
    try {
      const client = scope.run(() =>
        scope.get(stateSync.StateSyncClientService).use(contract as never),
      ) as {
        active: InstanceType<StateSyncModule["SyncedRecordClient"]>;
      };
      await waitFor(() => client.active.get("a") === "first", "scoped snapshot");
      expect(hosts.get("two")!.items.get("a")).toBe("second");
    } finally {
      scope.dispose();
      serverScope.dispose();
    }
  });

  it("rejects patches and ignores local writes for a readonly endpoint", async () => {
    const contract = stateSync.defineStateSyncContract("nightly-readonly", {
      active: stateSync.stateSync.record(zod.z.string()),
    });
    const server = createHarness(contract);
    const host = server.host;
    host.items.set("a", "one");
    try {
      const client = server.client() as {
        active: InstanceType<StateSyncModule["SyncedRecordClient"]>;
      };
      await waitFor(() => client.active.get("a") === "one", "readonly snapshot");

      client.active.items.set("local", "not-sent");
      await new Promise((resolve) => setTimeout(resolve, 5));
      expect(host.items.has("local")).toBe(false);

      await expect(
        server.routes.request("/rpc/state-sync:nightly-readonly.active", {
          set: { forced: "no" },
        }),
      ).rejects.toThrow("State-sync path is read-only: /state-sync/nightly-readonly.active");

      host.items.set("b", "two");
      await waitFor(() => client.active.get("b") === "two", "readonly remote frame");
    } finally {
      server.dispose();
    }
  });

  it("releases a registration's streams and resubscribes to the replacement host", async () => {
    const contract = stateSync.defineStateSyncContract("registration-lifecycle", {
      active: stateSync.stateSync.record(zod.z.string()),
    });
    const { serverScope, server, syncServer } = createServer();
    const routes: Routes = {
      request: (path, body, signal) =>
        server.handleCall(path.replace(/^\/rpc\//, ""), [], body, signal),
      openStream: (path, body, signal) => server.handleStream(path, [], body, signal),
    };
    const scope = createClientScope(routes, []);
    try {
      const first = serverScope.run(
        () => new stateSync.SyncedRecordHost<string>([["phase", "first"]]),
      );
      const replacement = serverScope.run(
        () => new stateSync.SyncedRecordHost<string>([["phase", "replacement"]]),
      );
      const unsubscribed = vi.fn();
      const subscribe = first.subscribe.bind(first);
      vi.spyOn(first, "subscribe").mockImplementation((listener) => {
        const unsubscribe = subscribe(listener);
        return () => {
          unsubscribe();
          unsubscribed();
        };
      });

      const registration = serverScope.createChild();
      registration.run(() => syncServer.useHandlers(contract, { active: () => first }));
      const client = scope.run(() => scope.get(stateSync.StateSyncClientService).use(contract));
      await expect.poll(() => client.active.get("phase")).toBe("first");
      const paused = server
        .handleStream("/stream/state-sync:registration-lifecycle.active", [], undefined)
        [Symbol.asyncIterator]();
      expect((await paused.next()).done).toBe(false);

      registration.dispose();
      expect(unsubscribed).toHaveBeenCalledTimes(2);
      expect((await paused.next()).done).toBe(true);
      serverScope.run(() => syncServer.useHandlers(contract, { active: () => replacement }));
      await expect.poll(() => client.active.get("phase"), { timeout: 3_000 }).toBe("replacement");

      replacement.items.set("server", "update");
      await expect.poll(() => client.active.get("server")).toBe("update");
    } finally {
      scope.dispose();
      serverScope.dispose();
    }
  });

  it("skips a patch when its StateSync registration or RPC request ends during host resolution", async () => {
    const { serverScope, server, syncServer } = createServer();
    const contract = stateSync.defineStateSyncContract("patch-lifetime", {
      active: stateSync.stateSync.array(zod.z.object({ id: zod.z.string() }), { writable: true }),
    });
    const route = "state-sync:patch-lifetime.active";
    const registration = serverScope.createChild();
    const replacement = serverScope.createChild();
    const canceled = new AbortController();
    const reason = new Error("patch caller closed");
    try {
      const oldHost = serverScope.run(() => new stateSync.SyncedArrayHost<{ id: string }>());
      const newHost = serverScope.run(() => new stateSync.SyncedArrayHost<{ id: string }>());
      registration.run(() =>
        syncServer.useHandlers(contract, {
          active: () => {
            registration.dispose();
            replacement.run(() =>
              syncServer.useHandlers(contract, {
                active: () => {
                  canceled.abort(reason);
                  return newHost;
                },
              }),
            );
            return oldHost;
          },
        }),
      );

      const insert = (id: string) => ({
        opId: id,
        ops: [{ type: "insert", id, beforeId: null, item: { id } }],
      });
      await expect(server.handleCall(route, [], insert("old route"))).rejects.toMatchObject({
        name: "AbortError",
      });
      expect(oldHost.items).toEqual([]);

      await expect(
        server.handleCall(route, [], insert("canceled"), canceled.signal),
      ).rejects.toBe(reason);
      expect(newHost.items).toEqual([]);

      await server.handleCall(route, [], insert("current"));
      expect(newHost.items).toEqual([{ id: "current" }]);
    } finally {
      serverScope.dispose();
    }
  });

  it("serializes value hosts and clients without echoing resets", () => {
    const frames: unknown[] = [];
    const owner = di.Scope.createRoot();
    const host = owner.run(() => new stateSync.SyncedValueHost("a"));
    const unsubscribe = host.subscribe((frame) => frames.push(frame));
    try {
      host.value = "b";
      expect(frames).toEqual([{ type: "value", value: "b" }]);
      expect(host.snapshot()).toEqual({ value: "b" });

      host.value = "b";
      expect(frames).toHaveLength(1);
    } finally {
      unsubscribe();
      owner.dispose();
    }

    const client = new stateSync.SyncedValueClient<string>();
    expect(client.synced).toBe(false);
    client.reset({ value: "server" });
    expect(client.value).toBe("server");
    expect(client.synced).toBe(true);
    client.receive({ type: "value", value: "remote" });
    expect(client.value).toBe("remote");
  });
});

describe("state-sync client reconciliation", () => {
  it.each([
    { scenario: "delayed frames", reconnect: false },
    { scenario: "a reconnect snapshot", reconnect: true },
  ])("keeps array writes ordered when a reply overtakes $scenario", async ({ reconnect }) => {
    const contract = stateSync.defineStateSyncContract("array-ordering", {
      items: stateSync.stateSync.array(zod.z.object({ id: zod.z.string() }), { writable: true }),
    });
    const { serverScope, server, syncServer } = createServer();
    const host = serverScope.run(() => new stateSync.SyncedArrayHost([{ id: "start" }]))!;
    serverScope.run(() => syncServer.useHandlers(contract, { items: () => host }));
    const routes: Routes = {
      request: (path, body, signal) =>
        server.handleCall(path.replace(/^\/rpc\//, ""), [], body, signal),
      openStream: (path, body, signal) => server.handleStream(path, [], body, signal),
    };
    const releaseFrames = Promise.withResolvers<void>();
    const localReply = Promise.withResolvers<void>();
    let connections = 0;
    const firstScope = createClientScope(
      {
        async request(path, body, signal) {
          const result = await routes.request(path, body, signal);
          localReply.resolve();
          return result;
        },
        async *openStream(path, body, signal) {
          const held = ++connections === 1;
          for await (const message of routes.openStream(path, body, signal)) {
            const parsed = typeof message === "string" ? (JSON.parse(message) as { type: string }) : (message as { type: string });
            if (held && parsed.type === "frame") {
              await releaseFrames.promise;
              if (reconnect) throw new Error("connection lost");
            }
            yield message;
          }
        },
      },
      [],
    );
    const secondScope = createClientScope(routes, []);
    try {
      const first = firstScope.run(() =>
        firstScope.get(stateSync.StateSyncClientService).use(contract),
      ).items;
      const second = secondScope.run(() =>
        secondScope.get(stateSync.StateSyncClientService).use(contract),
      ).items;
      await waitFor(() => first.items.length === 1 && second.items.length === 1, "snapshots");

      const ids = (items: readonly { id: string }[]) => items.map(({ id }) => id);
      second.items.push({ id: "remote" });
      await waitFor(() => host.rev === 1, "remote write");
      first.items.push({ id: "local" });
      await localReply.promise;
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(ids(first.items)).toEqual(["start", "local"]);

      if (reconnect) {
        await waitFor(() => second.items.some(({ id }) => id === "local"), "local write on the second client");
        second.items.splice(second.items.findIndex(({ id }) => id === "local"), 1);
        await waitFor(() => host.rev === 3, "remote removal of the acknowledged item");
      }
      releaseFrames.resolve();
      await expect.poll(() => ids(first.items), { timeout: 3_000 }).toEqual(ids(host.items));
    } finally {
      releaseFrames.resolve();
      firstScope.dispose();
      secondScope.dispose();
      serverScope.dispose();
    }
  });

  it("keeps unchanged record entries when a reconnect snapshot arrives", async () => {
    const contract = stateSync.defineStateSyncContract("record-reconnect", {
      active: stateSync.stateSync.record(zod.z.object({ step: zod.z.string() })),
    });
    const { serverScope, server, syncServer } = createServer();
    const host = serverScope.run(
      () =>
        new stateSync.SyncedRecordHost([
          ["stable", { step: "streaming" }],
          ["changing", { step: "old" }],
          ["removed", { step: "done" }],
        ]),
    )!;
    const routes: Routes = {
      request: (path, body, signal) =>
        server.handleCall(path.replace(/^\/rpc\//, ""), [], body, signal),
      openStream: (path, body, signal) => server.handleStream(path, [], body, signal),
    };
    const scope = createClientScope(routes, []);
    try {
      const registration = serverScope.createChild();
      registration.run(() => syncServer.useHandlers(contract, { active: () => host }));
      const client = scope.run(() => scope.get(stateSync.StateSyncClientService).use(contract));
      await expect.poll(() => client.active.get("removed")?.step).toBe("done");
      const stable = client.active.get("stable");

      registration.dispose();
      host.items.delete("removed");
      host.items.set("changing", { step: "new" });
      host.items.set("added", { step: "queued" });
      serverScope.run(() => syncServer.useHandlers(contract, { active: () => host }));

      await expect.poll(() => client.active.get("added")?.step, { timeout: 3_000 }).toBe("queued");
      expect(client.active.get("removed")).toBeUndefined();
      expect(client.active.get("changing")?.step).toBe("new");
      expect(client.active.get("stable")).toBe(stable);
    } finally {
      scope.dispose();
      serverScope.dispose();
    }
  });
});
