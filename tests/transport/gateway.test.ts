import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it, vi } from "vite-plus/test";
import { createHarnessModules, type HarnessModules } from "../helpers/harness-modules.ts";
import { loadOwnerAuthority } from "../helpers/owner-authority.ts";

type GatewayModule = typeof import("../../packages/gateway/src/index.ts");
type GatewayWebModule = typeof import("../../packages/gateway/src/web.ts");
type RpcModule = typeof import("../../packages/rpc/src/index.ts");
type StreamModule = typeof import("../../packages/stream/src/index.ts");
type DiModule = typeof import("../../packages/di/src/index.ts");
type TransportModule = typeof import("../../packages/transport/src/index.ts");
type WebTransportModule = typeof import("../../packages/transport-web/src/client.ts");
type ZodModule = { z: typeof import("zod").z };
type RootServerTransport = import("../../packages/transport/src/index.ts").RootServerTransport;

let harness: HarnessModules;
let gateway: GatewayModule;
let gatewayWeb: GatewayWebModule;
let rpc: RpcModule;
let stream: StreamModule;
let di: DiModule;
let transports: TransportModule;
let webTransports: WebTransportModule;
let zod: ZodModule;

beforeAll(async () => {
  harness = await createHarnessModules();
  [gateway, gatewayWeb, rpc, stream, di, transports, webTransports, zod] = await Promise.all([
    harness.load<GatewayModule>("/packages/gateway/src/index.ts"),
    harness.load<GatewayWebModule>("/packages/gateway/src/web.ts"),
    harness.load<RpcModule>("/packages/rpc/src/index.ts"),
    harness.load<StreamModule>("/packages/stream/src/index.ts"),
    harness.load<DiModule>("/packages/di/src/index.ts"),
    harness.load<TransportModule>("/packages/transport/src/index.ts"),
    harness.load<WebTransportModule>("/packages/transport-web/src/client.ts"),
    harness.load<ZodModule>("/packages/rpc/node_modules/zod/index.js"),
  ]);
});

afterAll(async () => {
  await harness.close();
});

it("routes pending RPCs to the harness selected when each request starts", async () => {
  const server = createServer();
  const ownerAuthority = await loadOwnerAuthority(harness);
  gatewayWeb.attachHttpGateway(
    server,
    async (harnessId) =>
      new (class extends transports.TransportClient {
        override async call() {
          return harnessId;
        }

        override async *stream() {}
      })(),
    { authenticators: [{ authenticate: () => ({ surfaceId: "test", authority: ownerAuthority }) }] },
  );
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const scope = di.Scope.createRoot();
  try {
    const port = (server.address() as AddressInfo).port;
    vi.stubGlobal("location", { protocol: "http:", host: `127.0.0.1:${port}` });
    scope.provide(webTransports.WebTransportConnection);
    const connection = scope.get(webTransports.WebTransportConnection);

    connection.setHarnessId("first");
    const first = connection.call([], "rpc:runtime.target");
    connection.setHarnessId("second");
    const second = connection.call([], "rpc:runtime.target");

    await expect(Promise.all([first, second])).resolves.toEqual(["first", "second"]);
  } finally {
    try {
      scope.dispose();
    } finally {
      vi.unstubAllGlobals();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }
});

interface Frame {
  readonly type: string;
  readonly id?: string;
  readonly ok?: boolean;
  readonly result?: unknown;
  readonly error?: string;
  readonly data?: unknown;
}

class FrameRecorder {
  readonly frames: Frame[] = [];
  private readonly waiters: Array<{
    readonly predicate: (frames: readonly Frame[]) => boolean;
    readonly resolve: () => void;
    readonly timer: ReturnType<typeof setTimeout>;
  }> = [];

  push(frame: Frame): void {
    this.frames.push(frame);
    for (const waiter of [...this.waiters]) {
      if (!waiter.predicate(this.frames)) continue;
      clearTimeout(waiter.timer);
      this.waiters.splice(this.waiters.indexOf(waiter), 1);
      waiter.resolve();
    }
  }

  waitFor(predicate: (frames: readonly Frame[]) => boolean, label: string): Promise<void> {
    if (predicate(this.frames)) return Promise.resolve();
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(`timed out waiting for ${label}`));
      }, 10_000);
      this.waiters.push({ predicate, resolve, timer });
    });
  }

  ofType(type: string): Frame[] {
    return this.frames.filter((frame) => frame.type === type);
  }
}

interface Client {
  readonly recorder: FrameRecorder;
  send(frame: unknown): void;
  close(): Promise<void>;
}

async function openClient(port: number): Promise<Client> {
  const socket = new WebSocket(`ws://127.0.0.1:${port}/api/transport/ws`);
  const recorder = new FrameRecorder();
  socket.addEventListener("message", (event) => {
    recorder.push(JSON.parse(String(event.data)) as Frame);
  });
  await new Promise<void>((resolve, reject) => {
    socket.addEventListener("open", () => resolve(), { once: true });
    socket.addEventListener("error", () => reject(new Error("WebSocket connection failed")), {
      once: true,
    });
  });
  return {
    recorder,
    send(frame) {
      socket.send(JSON.stringify(frame));
    },
    async close() {
      if (socket.readyState === WebSocket.CLOSED) return;
      const closed = new Promise<void>((resolve) =>
        socket.addEventListener("close", () => resolve(), { once: true }),
      );
      socket.close();
      await closed;
    },
  };
}

interface GatewayHarness {
  readonly port: number;
  readonly scope: InstanceType<DiModule["Scope"]>;
  readonly rpcServer: InstanceType<RpcModule["RpcServerService"]>;
  readonly streamServer: InstanceType<StreamModule["StreamServerService"]>;
  readonly resolvedIds: Array<string | undefined>;
  scoped(segments: readonly string[]): {
    readonly scope: InstanceType<DiModule["Scope"]>;
    readonly rpcServer: InstanceType<RpcModule["RpcServerService"]>;
    readonly streamServer: InstanceType<StreamModule["StreamServerService"]>;
  };
  close(): Promise<void>;
}

async function createGateway(): Promise<GatewayHarness> {
  const scope = di.Scope.createRoot();
  scope.provideAll([
    [transports.ServerTransport, transports.RootServerTransport],
    rpc.RpcServerService,
    stream.StreamServerService,
  ]);
  const runtime = scope.get(transports.ServerTransport) as RootServerTransport;
  const rpcServer = scope.get(rpc.RpcServerService);
  const streamServer = scope.get(stream.StreamServerService);
  const resolvedIds: Array<string | undefined> = [];
  const server = createServer();
  const ownerAuthority = await loadOwnerAuthority(harness);
  gatewayWeb.attachHttpGateway(
    server,
    async (harnessId) => {
      resolvedIds.push(harnessId);
      if (harnessId === "missing") throw new Error("unknown harness");
      return runtime;
    },
    { authenticators: [{ authenticate: () => ({ surfaceId: "test", authority: ownerAuthority }) }] },
  );
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const port = (server.address() as AddressInfo).port;
  return {
    port,
    scope,
    rpcServer,
    streamServer,
    resolvedIds,
    scoped(segments) {
      let current = scope;
      for (const segment of segments) {
        const parent = current.get(transports.ServerTransport);
        current = current.createChild();
        current.provideAll([
          [transports.ServerTransport, parent.childScope(segment)],
          rpc.RpcServerService,
          stream.StreamServerService,
        ]);
      }
      return {
        scope: current,
        rpcServer: current.get(rpc.RpcServerService),
        streamServer: current.get(stream.StreamServerService),
      };
    },
    async close() {
      try {
        await new Promise<void>((resolve, reject) =>
          server.close((error) => (error ? reject(error) : resolve())),
        );
      } finally {
        scope.dispose();
      }
    },
  };
}

function echoContract() {
  return rpc.defineRpcContract("demo", {
    echo: rpc.rpc.call(zod.z.unknown(), zod.z.unknown()),
  });
}

it.each(["rpc", "stream"] as const)(
  "discards a %s result received before its consumer retired",
  async (kind) => {
    const { z } = await harness.load<{ z: typeof import("zod").z }>(
      "/packages/rpc/node_modules/zod/index.js",
    );
    const endpoint = z.string();
    const rpcContract = rpc.defineRpcContract("delivery-owner", {
      echo: rpc.rpc.call(endpoint, endpoint),
    });
    const streamContract = stream.defineStreamContract("delivery-owner", {
      echo: stream.stream.channel(endpoint, endpoint),
    });
    const server = await createGateway();
    const root = di.Scope.createRoot();
    let afterDelivery: (() => void) | undefined;
    const sentBodies: unknown[] = [];

    class DeliveryTransport extends webTransports.WebTransportClient {
      override async call(route: string, options?: transports.TransportCallOptions) {
        sentBodies.push(options?.body);
        const result = await super.call(route, options);
        afterDelivery?.();
        return result;
      }

      override async *stream(route: string, options?: transports.TransportCallOptions) {
        sentBodies.push(options?.body);
        for await (const chunk of super.stream(route, options)) {
          afterDelivery?.();
          yield chunk;
        }
      }
    }

    try {
      vi.stubGlobal("location", { protocol: "http:", host: `127.0.0.1:${server.port}` });
      root.provideAll([
        webTransports.WebTransportConnection,
        [transports.TransportClient, DeliveryTransport],
        rpc.RpcClientService,
        stream.StreamClientService,
      ]);
      root.run(() => {
        server.rpcServer.useHandlers(rpcContract, { echo: (input) => input });
        server.streamServer.useHandlers(streamContract, {
          echo: async function* (input) {
            yield input;
          },
        });
      });
      const acquire = () => {
        if (kind === "rpc") return root.get(rpc.RpcClientService).use(rpcContract).echo;
        const client = root.get(stream.StreamClientService).use(streamContract);
        return async (input: string, signal?: AbortSignal) => {
          for await (const chunk of client.echo(input, signal)) return chunk;
          throw new Error("Expected a stream chunk");
        };
      };

      const retired = root.createChild();
      const previous = retired.run(acquire);
      afterDelivery = () => retired.dispose();
      await expect(previous("retired")).rejects.toMatchObject({ name: "AbortError" });

      const current = root.createChild().run(acquire);
      afterDelivery = undefined;
      await expect(current("active")).resolves.toBe("active");
      const reason = new Error("Caller canceled after the frame arrived");
      const caller = new AbortController();
      afterDelivery = () => caller.abort(reason);
      await expect(current("canceled", caller.signal)).rejects.toBe(reason);
      await expect(current("pre-aborted", caller.signal)).rejects.toBe(reason);
      expect(sentBodies).toEqual([
        JSON.stringify("retired"),
        JSON.stringify("active"),
        JSON.stringify("canceled"),
      ]);
    } finally {
      try {
        root.dispose();
      } finally {
        vi.unstubAllGlobals();
        await server.close();
      }
    }
  },
);

it("dispatches only to the registration that owns a completed runtime resolution", async () => {
  const resolutionStarted = Promise.withResolvers<void>();
  const oldResolution = Promise.withResolvers<RootServerTransport>();
  const oldCall = vi.fn(async () => "retired");
  const newCall = vi.fn(async () => "current");
  const handleStream = async function* () {};
  class MockTransportClient extends transports.TransportClient {
    private readonly onCall: transports.TransportClient["call"];
    private readonly onStream: transports.TransportClient["stream"];

    constructor(
      onCall: transports.TransportClient["call"],
      onStream: transports.TransportClient["stream"],
    ) {
      super();
      this.onCall = onCall;
      this.onStream = onStream;
    }

    override call(route: string, options?: transports.TransportCallOptions) {
      return this.onCall(route, options);
    }

    override stream(route: string, options?: transports.TransportCallOptions) {
      return this.onStream(route, options);
    }
  }
  const oldRuntime = new MockTransportClient(oldCall, handleStream);
  const newRuntime = new MockTransportClient(newCall, handleStream);
  let resolution = oldResolution.promise;
  const dispose = vi.fn();
  const registration = {
    meta: { harnessId: "worker", name: "Worker", kind: "test" },
    resolveRuntime() {
      resolutionStarted.resolve();
      return resolution;
    },
    dispose,
  };
  const registry = gateway.createHarnessRegistry();
  registry.register(registration);
  expect(() => registry.register({ ...registration })).toThrow(
    "Harness 'worker' is already registered",
  );

  const server = createServer();
  const ownerAuthority = await loadOwnerAuthority(harness);
  gatewayWeb.attachHttpGateway(server, registry, {
    authenticators: [{ authenticate: () => ({ surfaceId: "test", authority: ownerAuthority }) }],
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  let client: Client | undefined;
  try {
    client = await openClient((server.address() as AddressInfo).port);
    client.send({ type: "request", id: "old", route: "rpc:demo.echo" });
    await resolutionStarted.promise;

    await registry.unregister("worker");
    expect(dispose).toHaveBeenCalledTimes(1);
    resolution = Promise.resolve(newRuntime);
    registry.register(registration);
    oldResolution.resolve(oldRuntime);
    client.send({ type: "request", id: "new", route: "rpc:demo.echo" });
    await client.recorder.waitFor(
      (frames) => frames.filter((frame) => frame.type === "response").length === 2,
      "responses from both runtime resolutions",
    );

    const responses = client.recorder.ofType("response");
    expect(responses.find((frame) => frame.id === "old")).toMatchObject({
      ok: false,
      error: "Harness 'worker' was unregistered during runtime resolution",
    });
    expect(responses.find((frame) => frame.id === "new")).toMatchObject({
      ok: true,
      result: "current",
    });
    expect(oldCall).not.toHaveBeenCalled();
    expect(newCall).toHaveBeenCalledTimes(1);
  } finally {
    oldResolution.resolve(oldRuntime);
    await client?.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await registry.unregister("worker");
  }
});

describe("websocket gateway", () => {
  it("round-trips RPC and streams through the real DI transport and gateway", async () => {
    const gatewayHarness = await createGateway();
    const scope = di.Scope.createRoot();
    try {
      vi.stubGlobal("location", {
        protocol: "http:",
        host: `127.0.0.1:${gatewayHarness.port}`,
      });
      scope.provideAll([
        webTransports.WebTransportConnection,
        [transports.TransportClient, di.createDescriptor(webTransports.WebTransportClient, ["session", "s1"])],
      ]);
      const child = scope.get(transports.TransportClient).childScope("workspace");
      const transport = scope.createInstance(child.ctor, ...child.staticArguments);
      const workspace = gatewayHarness.scoped(["session", "s1", "workspace"]);
      const countContract = stream.defineStreamContract("demo", {
        count: stream.stream.channel(zod.z.custom<{ count: number }>(), zod.z.unknown()),
      });
      workspace.scope.run(() => {
        workspace.rpcServer.useHandlers(echoContract(), {
          echo: (input) => ({ input, scope: "workspace" }),
        });
        workspace.streamServer.useHandlers(countContract, {
          count: async function* (input) {
            for (let index = 0; index < input.count; index++) {
              yield { index, scope: "workspace" };
            }
          },
        });
      });

      await expect(
        transport.call("rpc:demo.echo", { body: JSON.stringify({ text: "hello" }) }),
      ).resolves.toBe(JSON.stringify({ input: { text: "hello" }, scope: "workspace" }));
      await expect(transport.call("rpc:demo.missing")).rejects.toThrow(
        "Unknown call route: rpc:demo.missing",
      );
      const chunks: unknown[] = [];
      for await (const chunk of transport.stream("stream:demo.count", {
        body: JSON.stringify({ count: 2 }),
      })) {
        chunks.push(JSON.parse(chunk as string));
      }
      expect(chunks).toEqual([
        { index: 0, scope: "workspace" },
        { index: 1, scope: "workspace" },
      ]);
    } finally {
      try {
        scope.dispose();
      } finally {
        vi.unstubAllGlobals();
        await gatewayHarness.close();
      }
    }
  });

  it("routes an RPC call with its scope and serializes the handler result", async () => {
    const gatewayHarness = await createGateway();
    const seen: unknown[] = [];
    gatewayHarness.scope.run(() => {
      gatewayHarness.rpcServer.useHandlers(echoContract(), {
        echo: () => ({ echoed: null, scoped: false }),
      });
    });
    const session = gatewayHarness.scoped(["session", "s1"]);
    session.scope.run(() => {
      session.rpcServer.useHandlers(echoContract(), {
        echo: (input) => {
          seen.push(input);
          return { echoed: input, scoped: true };
        },
      });
    });
    const client = await openClient(gatewayHarness.port);
    try {
      client.send({
        type: "request",
        id: "rpc-1",
        scope: ["session", "s1"],
        route: "rpc:demo.echo",
        body: JSON.stringify({ value: 42 }),
      });
      await client.recorder.waitFor(
        (frames) => frames.some((frame) => frame.type === "response"),
        "RPC response",
      );
      expect(client.recorder.ofType("response")[0]).toEqual({
        type: "response",
        id: "rpc-1",
        ok: true,
        result: JSON.stringify({ echoed: { value: 42 }, scoped: true }),
      });
      expect(seen).toEqual([{ value: 42 }]);
    } finally {
      await client.close();
      await gatewayHarness.close();
    }
  });

  it.each(["local cancellation", "cancellation after remote EOF", "remote EOF", "remote error"])(
    "handles buffered stream chunks after %s through the real gateway",
    async (finish) => {
      const gatewayHarness = await createGateway();
      const scope = di.Scope.createRoot();
      const sent = Promise.withResolvers<void>();
      const closed = Promise.withResolvers<void>();
      const keepOpen = finish === "local cancellation";
      try {
        vi.stubGlobal("location", {
          protocol: "http:",
          host: `127.0.0.1:${gatewayHarness.port}`,
        });
        scope.provideAll([
          webTransports.WebTransportConnection,
          [transports.TransportClient, webTransports.WebTransportClient],
        ]);
        const transport = scope.get(transports.TransportClient);
        const contract = stream.defineStreamContract("demo", {
          buffered: stream.stream.channel(zod.z.unknown(), zod.z.unknown()),
        });
        scope.run(() => {
          gatewayHarness.rpcServer.useHandlers(echoContract(), { echo: (input) => input });
          gatewayHarness.streamServer.useHandlers(contract, {
            buffered: async function* (_input, ctx) {
              yield "first";
              yield "buffered";
              sent.resolve();
              if (finish === "remote error") throw new Error("remote stream failed");
              if (keepOpen) {
                await new Promise<void>((resolve) =>
                  ctx.signal?.addEventListener("abort", () => resolve(), { once: true }),
                );
                closed.resolve();
              }
            },
          });
        });

        const controller = new AbortController();
        const subscription = transport.stream("stream:demo.buffered", {
          body: "{}",
          signal: controller.signal,
        });
        const events = subscription[Symbol.asyncIterator]();
        await expect(events.next()).resolves.toEqual({ value: JSON.stringify("first"), done: false });
        await sent.promise;
        // The RPC response follows the buffered chunk and any terminal frame on the same socket.
        await expect(
          transport.call("rpc:demo.echo", { body: JSON.stringify("received") }),
        ).resolves.toBe(JSON.stringify("received"));

        if (keepOpen || finish === "cancellation after remote EOF") {
          const reason = new Error("subscriber canceled");
          controller.abort(reason);
          await expect(events.next()).rejects.toBe(reason);
          if (keepOpen) await closed.promise;
          return;
        }
        await expect(events.next()).resolves.toEqual({ value: JSON.stringify("buffered"), done: false });
        if (finish === "remote error") {
          await expect(events.next()).rejects.toThrow("remote stream failed");
        } else {
          await expect(events.next()).resolves.toEqual({ value: undefined, done: true });
        }
      } finally {
        try {
          scope.dispose();
        } finally {
          vi.unstubAllGlobals();
          await gatewayHarness.close();
        }
      }
    },
  );

  it("returns protocol errors for unknown routes, failing handlers and unknown harnesses", async () => {
    const gatewayHarness = await createGateway();
    gatewayHarness.scope.run(() => {
      gatewayHarness.rpcServer.useHandlers(echoContract(), {
        echo: () => {
          throw new Error("handler exploded");
        },
      });
    });
    const client = await openClient(gatewayHarness.port);
    try {
      client.send({ type: "request", id: "missing-route", route: "rpc:demo.nope", body: {} });
      client.send({ type: "request", id: "failing", route: "rpc:demo.echo", body: {} });
      client.send({
        type: "request",
        id: "missing-harness",
        harnessId: "missing",
        route: "rpc:demo.echo",
        body: {},
      });
      await client.recorder.waitFor(
        (frames) => frames.filter((frame) => frame.type === "response").length === 3,
        "three error responses",
      );
      const responses = client.recorder.ofType("response");
      expect(responses.every((frame) => frame.ok === false)).toBe(true);
      expect(responses.find((frame) => frame.id === "missing-route")?.error).toContain(
        "Unknown call route: rpc:demo.nope",
      );
      expect(responses.find((frame) => frame.id === "failing")?.error).toBe("handler exploded");
      expect(responses.find((frame) => frame.id === "missing-harness")?.error).toBe(
        "unknown harness",
      );
      expect(gatewayHarness.resolvedIds).toContain("missing");
    } finally {
      await client.close();
      await gatewayHarness.close();
    }
  });

  it("streams chunks and completes with an end frame", async () => {
    const gatewayHarness = await createGateway();
    const countContract = stream.defineStreamContract("demo", {
      count: stream.stream.channel(zod.z.custom<{ count: number }>(), zod.z.unknown()),
    });
    gatewayHarness.scope.run(() => {
      gatewayHarness.streamServer.useHandlers(countContract, {
        count: async function* (input) {
          for (let i = 1; i <= input.count; i++) yield { index: i };
        },
      });
    });
    const client = await openClient(gatewayHarness.port);
    try {
      client.send({
        type: "stream:open",
        id: "stream-1",
        scope: [],
        route: "stream:demo.count",
        body: JSON.stringify({ count: 3 }),
      });
      await client.recorder.waitFor(
        (frames) => frames.some((frame) => frame.type === "stream:end"),
        "stream completion",
      );
      expect(client.recorder.ofType("stream:data").map((frame) => JSON.parse(frame.data as string))).toEqual([
        { index: 1 },
        { index: 2 },
        { index: 3 },
      ]);
      expect(client.recorder.ofType("stream:error")).toEqual([]);
    } finally {
      await client.close();
      await gatewayHarness.close();
    }
  });

  it("aborts the server stream when the client closes it", async () => {
    const gatewayHarness = await createGateway();
    let aborted!: () => void;
    const abortObserved = new Promise<void>((resolve) => (aborted = resolve));
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    const observed: Array<{ aborted: boolean }> = [];
    const countContract = stream.defineStreamContract("demo", {
      endless: stream.stream.channel(zod.z.unknown(), zod.z.unknown()),
    });
    gatewayHarness.scope.run(() => {
      gatewayHarness.streamServer.useHandlers(countContract, {
        endless: async function* (_input, ctx) {
          yield { first: true };
          ctx.signal?.addEventListener(
            "abort",
            () => {
              observed.push({ aborted: true });
              aborted();
            },
            { once: true },
          );
          await released;
          yield { leaked: true };
        },
      });
    });
    const client = await openClient(gatewayHarness.port);
    try {
      client.send({
        type: "stream:open",
        id: "endless",
        scope: [],
        route: "stream:demo.endless",
        body: {},
      });
      await client.recorder.waitFor(
        (frames) => frames.some((frame) => frame.type === "stream:data"),
        "first stream chunk",
      );
      client.send({ type: "stream:close", id: "endless" });
      await abortObserved;
      release();
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(observed).toEqual([{ aborted: true }]);
      expect(client.recorder.ofType("stream:data")).toEqual([
        { type: "stream:data", id: "endless", data: JSON.stringify({ first: true }) },
      ]);
      expect(client.recorder.ofType("stream:end")).toEqual([]);
    } finally {
      await client.close();
      await gatewayHarness.close();
    }
  });
});
