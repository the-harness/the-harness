import { afterAll, beforeAll, expect, it } from "vite-plus/test";
import { createHarnessModules, type HarnessModules } from "../helpers/harness-modules.ts";

type DiModule = typeof import("../../packages/di/src/index.ts");
type TransportModule = typeof import("../../packages/transport/src/index.ts");
type DirectModule = typeof import("../../packages/transport-direct/src/index.ts");
let harness: HarnessModules;
let di: DiModule;
let transport: TransportModule;
let direct: DirectModule;

beforeAll(async () => {
  harness = await createHarnessModules();
  [di, transport, direct] = await Promise.all([
    harness.load<DiModule>("/packages/di/src/index.ts"),
    harness.load<TransportModule>("/packages/transport/src/index.ts"),
    harness.load<DirectModule>("/packages/transport-direct/src/index.ts"),
  ]);
});
afterAll(async () => { await harness.close(); });

it("preserves replacement registrations that reuse call and stream callbacks", async () => {
  const root = di.createRootScope();
  const old = root.createChild();
  const replacement = root.createChild();
  const server = root.run(() => new transport.ServerTransport());
  const client = new direct.DirectTransportClient(server);
  const call = () => "reply";
  const stream = async function* () { yield "chunk"; };
  try {
    old.run(() => { server.useCall("route", call); server.useStream("route", stream); });
    replacement.run(() => { server.useCall("route", call); server.useStream("route", stream); });
    old.dispose();
    await expect(client.call("route")).resolves.toBe("reply");
    const chunks = [];
    for await (const chunk of client.stream("route")) chunks.push(chunk);
    expect(chunks).toEqual(["chunk"]);
    replacement.dispose();
    await expect(client.call("route")).rejects.toThrow("Unknown call route");
    await expect(client.stream("route")[Symbol.asyncIterator]().next()).rejects.toThrow("Unknown stream route");
  } finally { root.dispose(); }
});

it.each(["replace", "dispose"] as const)("cancels retired work and suppresses late delivery on %s", async (retire) => {
  const root = di.createRootScope();
  const owner = root.createChild();
  const replacement = root.createChild();
  const server = root.run(() => new transport.ServerTransport());
  const client = new direct.DirectTransportClient(server);
  const release = Promise.withResolvers<void>();
  const callStarted = Promise.withResolvers<void>();
  const streamStarted = Promise.withResolvers<void>();
  let callSignal: AbortSignal | undefined;
  let streamSignal: AbortSignal | undefined;
  let mutations = 0;
  try {
    owner.run(() => {
      server.useCall("route", async (_, signal) => {
        callSignal = signal;
        mutations++;
        callStarted.resolve();
        await release.promise;
        return "late reply";
      });
      server.useStream("route", async function* (_, signal) {
        streamSignal = signal;
        streamStarted.resolve();
        await release.promise;
        yield "late chunk";
      });
    });
    const call = client.call("route");
    const stream = client.stream("route")[Symbol.asyncIterator]();
    const chunk = stream.next();
    const callRejected = expect(call).rejects.toThrow("route retired");
    const streamRejected = expect(chunk).rejects.toThrow("route retired");
    await Promise.all([callStarted.promise, streamStarted.promise]);
    if (retire === "dispose") owner.dispose();
    else replacement.run(() => {
      server.useCall("route", () => "replacement");
      server.useStream("route", async function* () { yield "replacement"; });
    });
    expect(callSignal?.aborted).toBe(true);
    expect(streamSignal?.aborted).toBe(true);
    expect(mutations).toBe(1);
    release.resolve();
    await Promise.all([callRejected, streamRejected]);
    if (retire === "replace") await expect(client.call("route")).resolves.toBe("replacement");
  } finally { release.resolve(); root.dispose(); }
});

it("cancels binary response delivery and rejects registration after server disposal", async () => {
  const root = di.createRootScope();
  const owner = root.createChild();
  const server = root.run(() => new transport.ServerTransport());
  const client = new direct.DirectTransportClient(server);
  let signal: AbortSignal | undefined;
  try {
    owner.run(() => server.useCall("binary", (_, currentSignal) => {
      signal = currentSignal;
      return new ReadableStream<Uint8Array>();
    }));
    const response = await client.call("binary");
    if (!(response instanceof ReadableStream)) throw new Error("Expected binary response");
    const reader = response.getReader();
    const pending = expect(reader.read()).rejects.toThrow("route retired");
    owner.dispose();
    expect(signal?.aborted).toBe(true);
    await pending;
    root.dispose();
    const another = di.createRootScope();
    try {
      expect(() => another.run(() => server.useCall("late", () => "late"))).toThrow("is disposed");
      expect(() => another.run(() => server.useStream("late", async function* () {}))).toThrow("is disposed");
    } finally { another.dispose(); }
  } finally { root.dispose(); }
});

it("rejects registration without an active owner before replacing a live route", async () => {
  const root = di.createRootScope();
  const owner = root.createChild();
  const inactive = root.createChild();
  const server = root.run(() => new transport.ServerTransport());
  const client = new direct.DirectTransportClient(server);
  try {
    owner.run(() => {
      server.useCall("route", () => "live");
      server.useStream("route", async function* () { yield "live"; });
    });
    const register = () => {
      expect(() => server.useCall("route", () => "inactive")).toThrow("active EffectScope");
      expect(() => server.useStream("route", async function* () { yield "inactive"; })).toThrow("active EffectScope");
    };
    register();
    inactive.run(() => {
      inactive.dispose();
      register();
    });
    await expect(client.call("route")).resolves.toBe("live");
    await expect(client.stream("route")[Symbol.asyncIterator]().next()).resolves.toEqual({ done: false, value: "live" });
  } finally { root.dispose(); }
});
