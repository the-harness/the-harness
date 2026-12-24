import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";
import { createHarnessModules, type HarnessModules } from "../helpers/harness-modules.ts";

type DiModule = typeof import("../../packages/di/src/index.ts");
type TransportModule = typeof import("../../packages/transport/src/index.ts");
type WebTransportModule = typeof import("../../packages/transport-web/src/client.ts");

let harness: HarnessModules;
let di: DiModule;
let transports: TransportModule;
let webTransports: WebTransportModule;

beforeAll(async () => {
  harness = await createHarnessModules();
  [di, transports, webTransports] = await Promise.all([
    harness.load<DiModule>("/packages/di/src/index.ts"),
    harness.load<TransportModule>("/packages/transport/src/index.ts"),
    harness.load<WebTransportModule>("/packages/transport-web/src/client.ts"),
  ]);
});

afterAll(async () => {
  await harness.close();
});

interface SentFrame {
  readonly type: string;
  readonly id?: string;
  readonly scope?: readonly string[];
  readonly harnessId?: string;
  readonly route?: string;
  readonly body?: unknown;
}

type Listener = (event: { readonly data?: unknown; readonly code?: number; readonly reason?: string }) => void;

class FakeWebSocket {
  static readonly OPEN = 1;
  static readonly CLOSED = 3;
  static instances: FakeWebSocket[] = [];
  readyState = 0;
  readonly sent: SentFrame[] = [];
  private readonly listeners = new Map<string, Set<Listener>>();
  readonly url: string;

  constructor(url: string) {
    this.url = url;
    FakeWebSocket.instances.push(this);
    queueMicrotask(() => {
      if (this.readyState !== 0) return;
      this.readyState = FakeWebSocket.OPEN;
      this.emit("open", {});
    });
  }

  addEventListener(type: string, listener: Listener): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener);
  }

  removeEventListener(type: string, listener: Listener): void {
    this.listeners.get(type)?.delete(listener);
  }

  send(data: string): void {
    this.sent.push(JSON.parse(data) as SentFrame);
  }

  close(): void {
    if (this.readyState === FakeWebSocket.CLOSED) return;
    this.readyState = FakeWebSocket.CLOSED;
    this.emit("close", { code: 1000, reason: "test socket closed" });
  }

  serverSend(frame: unknown): void {
    this.emit("message", { data: JSON.stringify(frame) });
  }

  private emit(type: string, event: { readonly data?: unknown; readonly code?: number; readonly reason?: string }): void {
    for (const listener of this.listeners.get(type) ?? []) {
      listener(event);
    }
  }
}

async function waitFor(predicate: () => boolean, label: string): Promise<void> {
  for (let index = 0; index < 500; index++) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
  throw new Error(`timed out waiting for ${label}`);
}

let scope: InstanceType<DiModule["Scope"]> | undefined;
let transport: InstanceType<TransportModule["TransportClient"]>;

beforeEach(() => {
  vi.stubGlobal("WebSocket", FakeWebSocket);
  vi.stubGlobal("location", { protocol: "http:", host: "harness.test" });
  scope = di.Scope.createRoot();
  scope.provideAll([
    webTransports.WebTransportConnection,
    [transports.TransportClient, di.createDescriptor(webTransports.WebTransportClient, ["session", "s1"])],
  ]);
  transport = scope.get(transports.TransportClient);
});

afterEach(() => {
  try {
    scope?.dispose();
  } finally {
    scope = undefined;
    for (const socket of FakeWebSocket.instances) socket.close();
    FakeWebSocket.instances = [];
    vi.unstubAllGlobals();
  }
});

async function socket(): Promise<FakeWebSocket> {
  await waitFor(() => FakeWebSocket.instances.length > 0, "websocket instance");
  const instance = FakeWebSocket.instances.at(-1)!;
  await waitFor(() => instance.readyState === FakeWebSocket.OPEN, "websocket open");
  return instance;
}

async function sentFrame(type: string, route: string) {
  const ws = await socket();
  const find = () => ws.sent.find((frame) => frame.type === type && frame.route === route);
  await waitFor(() => find() !== undefined, `${type} ${route}`);
  const frame = find()!;
  expect(frame.id).toEqual(expect.any(String));
  return { ws, frame };
}

describe("websocket transport client", () => {
  it("reports the acknowledged Harness and follows connection changes", async () => {
    const connection = scope!.get(webTransports.WebTransportConnection);
    expect(connection.status.value).toBe("disconnected");

    const firstRequest = transport.call("rpc:demo.connection");
    expect(connection.status.value).toBe("connecting");
    const { ws, frame } = await sentFrame("request", "rpc:demo.connection");
    expect(connection.status.value).toBe("connected");
    const hello = ws.sent.find((item) => item.type === "hello")!;
    ws.serverSend({ type: "ready", id: hello.id });
    expect(connection.roundTripTimeMs).toBeGreaterThanOrEqual(0);
    ws.serverSend({ type: "response", id: frame.id, ok: true, result: "true" });
    await expect(firstRequest).resolves.toBe("true");

    connection.setHarnessId("other");
    expect(ws.sent.filter((item) => item.type === "hello")).toHaveLength(1);
    const selected = transport.call("rpc:demo.selected");
    const { frame: selectedFrame } = await sentFrame("request", "rpc:demo.selected");
    expect(selectedFrame.harnessId).toBe("other");
    ws.serverSend({ type: "response", id: selectedFrame.id, ok: true, result: "other" });
    await expect(selected).resolves.toBe("other");

    ws.close();
    expect(connection.status.value).toBe("reconnecting");
    const reconnecting = connection.connect();
    expect(connection.status.value).toBe("reconnecting");
    await reconnecting;
    expect(connection.status.value).toBe("connected");
    const followUp = transport.call("rpc:demo.reconnect");
    const { ws: restored, frame: followUpFrame } = await sentFrame("request", "rpc:demo.reconnect");
    expect(restored).not.toBe(ws);
    expect(FakeWebSocket.instances).toHaveLength(2);
    expect(restored.sent[0]).toMatchObject({ type: "hello" });
    expect(restored.sent[0]).not.toHaveProperty("harnessId");
    expect(followUpFrame.harnessId).toBe("other");
    restored.serverSend({ type: "response", id: followUpFrame.id, ok: true, result: "true" });
    await expect(followUp).resolves.toBe("true");
  });

  it("sends scoped requests and resolves response frames", async () => {
    const child = transport.childScope("workspace");
    const scoped = scope!.createInstance(child.ctor, ...child.staticArguments);
    const result = scoped.call("rpc:demo.echo", { body: JSON.stringify({ value: 1 }) });
    const { ws, frame } = await sentFrame("request", "rpc:demo.echo");
    expect(frame).toEqual({
      type: "request",
      id: frame.id,
      scope: ["session", "s1", "workspace"],
      route: "rpc:demo.echo",
      body: JSON.stringify({ value: 1 }),
    });
    expect(ws.url).toBe("ws://harness.test/api/transport/ws");
    ws.serverSend({
      type: "response",
      id: frame.id,
      ok: true,
      result: JSON.stringify({ echoed: true }),
    });
    await expect(result).resolves.toBe(JSON.stringify({ echoed: true }));
  });

  it("accepts responses without ok and formats string, object and missing errors", async () => {
    const withoutOk = transport.call("rpc:demo.one");
    const { ws, frame: compat } = await sentFrame("request", "rpc:demo.one");
    ws.serverSend({ type: "response", id: compat.id, result: "legacy" });
    await expect(withoutOk).resolves.toBe("legacy");

    const objectError = transport.call("rpc:demo.two");
    const objectRejected = expect(objectError).rejects.toThrow("object failure");
    const { frame: objectFrame } = await sentFrame("request", "rpc:demo.two");
    ws.serverSend({
      type: "response",
      id: objectFrame.id,
      ok: false,
      error: { message: "object failure" },
    });
    await objectRejected;

    const stringError = transport.call("rpc:demo.three");
    const stringRejected = expect(stringError).rejects.toThrow("string failure");
    const { frame: stringFrame } = await sentFrame("request", "rpc:demo.three");
    ws.serverSend({ type: "response", id: stringFrame.id, ok: false, error: "string failure" });
    await stringRejected;

    const missingError = transport.call("rpc:demo.four");
    const missingRejected = expect(missingError).rejects.toThrow("Unknown RPC error");
    const { frame: missing } = await sentFrame("request", "rpc:demo.four");
    ws.serverSend({ type: "response", id: missing.id, ok: false, error: "" });
    await missingRejected;
  });

  it("rejects an aborted request without leaving it pending", async () => {
    const controller = new AbortController();
    const pending = transport.call("rpc:demo.slow", { signal: controller.signal });
    const rejected = expect(pending).rejects.toThrow("cancelled");
    const { ws, frame: cancelled } = await sentFrame("request", "rpc:demo.slow");
    controller.abort(new Error("cancelled"));
    await rejected;

    const followUp = transport.call("rpc:demo.after-abort");
    const { frame: active } = await sentFrame("request", "rpc:demo.after-abort");
    expect(active.id).not.toBe(cancelled.id);
    ws.serverSend({ type: "response", id: cancelled.id, ok: true, result: "late" });
    ws.serverSend({ type: "response", id: active.id, ok: true, result: "fresh" });
    await expect(followUp).resolves.toBe("fresh");
  });

  it("streams chunks in order until end and forwards a stream error", async () => {
    const iterator = transport
      .stream("stream:demo.count", { body: JSON.stringify({ count: 2 }) })
      [Symbol.asyncIterator]();
    const first = iterator.next();
    const { ws, frame: open } = await sentFrame("stream:open", "stream:demo.count");
    expect(open).toMatchObject({
      type: "stream:open",
      scope: ["session", "s1"],
      route: "stream:demo.count",
      body: JSON.stringify({ count: 2 }),
    });

    ws.serverSend({ type: "stream:data", id: open.id, data: "1" });
    await expect(first).resolves.toEqual({ done: false, value: "1" });
    const second = iterator.next();
    ws.serverSend({ type: "stream:data", id: open.id, data: "2" });
    await expect(second).resolves.toEqual({ done: false, value: "2" });
    const end = iterator.next();
    ws.serverSend({ type: "stream:end", id: open.id });
    await expect(end).resolves.toEqual({ done: true, value: undefined });

    const failing = transport.stream("stream:demo.fail")[Symbol.asyncIterator]();
    const failedNext = failing.next();
    const rejected = expect(failedNext).rejects.toThrow("stream exploded");
    const { frame: failedOpen } = await sentFrame("stream:open", "stream:demo.fail");
    ws.serverSend({ type: "stream:error", id: failedOpen.id, error: "stream exploded" });
    await rejected;
  });

  it("sends stream:close when an active stream is aborted", async () => {
    const controller = new AbortController();
    const iterator = transport
      .stream("stream:demo.endless", { signal: controller.signal })
      [Symbol.asyncIterator]();
    const next = iterator.next();
    const rejected = expect(next).rejects.toThrow("stop stream");
    const { ws, frame: open } = await sentFrame("stream:open", "stream:demo.endless");
    controller.abort(new Error("stop stream"));
    await rejected;
    await waitFor(
      () => ws.sent.some((frame) => frame.type === "stream:close" && frame.id === open.id),
      "stream close frame",
    );
  });

  it("rejects every pending request and stream when the connection closes", async () => {
    const pending = transport.call("rpc:demo.after-close");
    const another = transport.call("rpc:demo.another");
    const iterator = transport.stream("stream:demo.active")[Symbol.asyncIterator]();
    const closed = Promise.all([
      expect(pending).rejects.toThrow("test socket closed"),
      expect(another).rejects.toThrow("test socket closed"),
      expect(iterator.next()).rejects.toThrow("test socket closed"),
    ]);
    const { ws } = await sentFrame("request", "rpc:demo.after-close");
    await sentFrame("request", "rpc:demo.another");
    await sentFrame("stream:open", "stream:demo.active");
    ws.close();
    await closed;
  });

  it("reconnects after a heartbeat timeout without waiting for the close handshake", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
    try {
      const stale = transport.call("rpc:demo.stale");
      const staleRejected = expect(stale).rejects.toThrow("WebSocket connection timed out");
      const { ws: staleSocket } = await sentFrame("request", "rpc:demo.stale");
      staleSocket.close = () => {
        staleSocket.readyState = 2;
      };
      vi.advanceTimersByTime(60_000);
      await staleRejected;

      await scope!.get(webTransports.WebTransportConnection).reconnectNow();
      const next = transport.call("rpc:demo.next");
      const { ws, frame } = await sentFrame("request", "rpc:demo.next");
      expect(ws).not.toBe(staleSocket);
      ws.serverSend({ type: "response", id: frame.id, ok: true, result: "ok" });
      await expect(next).resolves.toBe("ok");
    } finally {
      vi.useRealTimers();
    }
  });

  it("probes with a ping after timer throttling or sleep before timing out", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
    try {
      const connection = scope!.get(webTransports.WebTransportConnection);
      const first = transport.call("rpc:demo.alive");
      const { ws, frame: firstFrame } = await sentFrame("request", "rpc:demo.alive");
      ws.serverSend({ type: "response", id: firstFrame.id, ok: true, result: "ok" });
      await expect(first).resolves.toBe("ok");

      // Simulate system sleep / background throttling where Date.now() jumps >45s in one tick.
      vi.setSystemTime(Date.now() + 120_000);
      vi.advanceTimersByTime(15_000);

      expect(connection.status.value).toBe("connected");
      const wakePing = ws.sent.filter((item) => item.type === "ping").at(-1);
      expect(wakePing).toBeDefined();

      // Peer responds to the wake probe, so the connection stays alive.
      ws.serverSend({ type: "pong", id: wakePing!.id });
      const second = transport.call("rpc:demo.still-alive");
      const { frame: secondFrame } = await sentFrame("request", "rpc:demo.still-alive");
      ws.serverSend({ type: "response", id: secondFrame.id, ok: true, result: "still-ok" });
      await expect(second).resolves.toBe("still-ok");

      // If the peer does NOT respond to the wake probe, it times out after the pong window.
      const pending = transport.call("rpc:demo.dead");
      const pendingRejected = expect(pending).rejects.toBeInstanceOf(
        transports.TransportDisconnectedError,
      );
      await sentFrame("request", "rpc:demo.dead");

      vi.setSystemTime(Date.now() + 120_000);
      vi.advanceTimersByTime(15_000);
      expect(connection.status.value).toBe("connected");

      vi.advanceTimersByTime(45_000);
      await pendingRejected;
    } finally {
      vi.useRealTimers();
    }
  });

  it("sends a ping when the document becomes visible while connected", async () => {
    const doc = Object.assign(new EventTarget(), { visibilityState: "hidden" as string });
    vi.stubGlobal("document", doc);
    const localScope = di.Scope.createRoot();
    localScope.provideAll([
      webTransports.WebTransportConnection,
      [transports.TransportClient, di.createDescriptor(webTransports.WebTransportClient, ["session", "s2"])],
    ]);
    try {
      const localTransport = localScope.get(transports.TransportClient);
      const req = localTransport.call("rpc:demo.vis");
      const { ws, frame } = await sentFrame("request", "rpc:demo.vis");
      ws.serverSend({ type: "response", id: frame.id, ok: true, result: "ok" });
      await expect(req).resolves.toBe("ok");

      const pingsBefore = ws.sent.filter((item) => item.type === "ping").length;
      doc.visibilityState = "visible";
      doc.dispatchEvent(new Event("visibilitychange"));
      expect(ws.sent.filter((item) => item.type === "ping").length).toBe(pingsBefore + 1);
    } finally {
      localScope.dispose();
    }
  });

  it("closes its connection on scope disposal and refuses further requests", async () => {
    const pending = transport.call("rpc:demo.disposal");
    const rejected = expect(pending).rejects.toThrow("test socket closed");
    const { ws } = await sentFrame("request", "rpc:demo.disposal");
    scope!.dispose();
    await rejected;
    expect(ws.readyState).toBe(FakeWebSocket.CLOSED);
    await expect(transport.call("rpc:demo.disposed")).rejects.toThrow(
      "WebSocket transport has been disposed",
    );
    expect(FakeWebSocket.instances).toHaveLength(1);
  });
});
