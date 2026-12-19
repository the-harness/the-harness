import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import type { HarnessId } from "../../packages/harness-identity/src/types.ts";
import { authorizeGatewayRequest } from "../../apps/web/src/server/gateway-authorization.ts";
import { createHarnessModules, type HarnessModules } from "../helpers/harness-modules.ts";

type DiModule = typeof import("../../packages/di/src/index.ts");
type ReactivityModule = typeof import("reactivity");
type VariantsModule = typeof import("../../packages/variants/src/index.ts");
type TransportModule = typeof import("../../packages/transport/src/index.ts");
type DirectTransportModule = typeof import("../../packages/transport-direct/src/index.ts");
type WebTransportModule = typeof import("../../packages/transport-web/src/client.ts");
type GatewayUiModule = typeof import("../../packages/gateway/src/ui/index.ts");
type RpcModule = typeof import("../../packages/rpc/src/index.ts");
type StreamModule = typeof import("../../packages/stream/src/index.ts");
type StateSyncModule = typeof import("../../packages/state-sync/src/index.ts");
type FsModule = typeof import("../../packages/fs/src/index.ts");
type FsSetupsModule = typeof import("../../packages/fs/src/setups.ts");
type FsNodeModule = typeof import("../../packages/fs-node/src/index.ts");
type FsNodeSetupsModule = typeof import("../../packages/fs-node/src/setups.ts");
type FsUiIndexModule = typeof import("../../packages/fs/src/ui/index.ts");
type FsHarnessProviderModule = typeof import("../../packages/fs/src/ui/harness-provider.ts");

let harness: HarnessModules;
let di: DiModule;
let reactivityMod: ReactivityModule;
let variants: VariantsModule;
let transport: TransportModule;
let directTransport: DirectTransportModule;
let webTransport: WebTransportModule;
let gatewayUi: GatewayUiModule;
let rpc: RpcModule;
let stream: StreamModule;
let stateSync: StateSyncModule;
let fsMod: FsModule;
let fsSetups: FsSetupsModule;
let fsNode: FsNodeModule;
let fsNodeSetups: FsNodeSetupsModule;
let fsUiIndex: FsUiIndexModule;
let fsHarnessProvider: FsHarnessProviderModule;

const H1 = "h_11111111-1111-1111-1111-111111111111" as HarnessId;
const H2 = "h_22222222-2222-2222-2222-222222222222" as HarnessId;

let workDir: string;

beforeAll(async () => {
  harness = await createHarnessModules();
  [
    di,
    reactivityMod,
    variants,
    transport,
    directTransport,
    webTransport,
    gatewayUi,
    rpc,
    stream,
    stateSync,
    fsMod,
    fsSetups,
    fsNode,
    fsNodeSetups,
    fsUiIndex,
    fsHarnessProvider,
  ] = await Promise.all([
    harness.load<DiModule>("/packages/di/src/index.ts"),
    harness.load<ReactivityModule>("reactivity"),
    harness.load<VariantsModule>("/packages/variants/src/index.ts"),
    harness.load<TransportModule>("/packages/transport/src/index.ts"),
    harness.load<DirectTransportModule>("/packages/transport-direct/src/index.ts"),
    harness.load<WebTransportModule>("/packages/transport-web/src/client.ts"),
    harness.load<GatewayUiModule>("/packages/gateway/src/ui/index.ts"),
    harness.load<RpcModule>("/packages/rpc/src/index.ts"),
    harness.load<StreamModule>("/packages/stream/src/index.ts"),
    harness.load<StateSyncModule>("/packages/state-sync/src/index.ts"),
    harness.load<FsModule>("/packages/fs/src/index.ts"),
    harness.load<FsSetupsModule>("/packages/fs/src/setups.ts"),
    harness.load<FsNodeModule>("/packages/fs-node/src/index.ts"),
    harness.load<FsNodeSetupsModule>("/packages/fs-node/src/setups.ts"),
    harness.load<FsUiIndexModule>("/packages/fs/src/ui/index.ts"),
    harness.load<FsHarnessProviderModule>("/packages/fs/src/ui/harness-provider.ts"),
  ]);
});

afterAll(async () => {
  await harness.close();
});

beforeEach(() => {
  workDir = mkdtempSync(path.join(tmpdir(), "harness-fs-rpc-"));
});

afterEach(() => {
  rmSync(workDir, { recursive: true, force: true });
});

describe("Gateway observer authorization", () => {
  it("blocks converged FS write routes (including fs.mkdir), directory creation routes, and connectHarness for observer while allowing FS reads", () => {
    const observer = { surfaceId: "s-obs", role: "observer" as const };
    const owner = { surfaceId: "s-own", role: "owner" as const };

    const blockedForObserver = [
      "rpc:fs.write",
      "rpc:fs.writeStream",
      "rpc:fs.mkdir",
      "rpc:fs.rename",
      "rpc:fs.delete",
      "rpc:executor-host.createDirectory",
      "rpc:file-picker.createDirectory",
      "rpc:gateway.connectHarness",
    ];
    for (const route of blockedForObserver) {
      expect(authorizeGatewayRequest(observer, route)).toBe(false);
      expect(authorizeGatewayRequest(owner, route)).toBe(true);
    }

    const allowedForObserver = [
      "rpc:fs.capabilities",
      "rpc:fs.stat",
      "rpc:fs.read",
      "rpc:fs.readStream",
      "rpc:fs.readDir",
    ];
    for (const route of allowedForObserver) {
      expect(authorizeGatewayRequest(observer, route)).toBe(true);
    }
  });
});

describe("WebTransportConnection.readyPayload and UiGatewayService.role/connected", () => {
  it("exposes raw readyPayload on WebTransportConnection and derives role/connected on UiGatewayService", async () => {
    type Listener = (event: {
      readonly data?: unknown;
      readonly code?: number;
      readonly reason?: string;
    }) => void;
    class FakeWs {
      static readonly OPEN = 1;
      static readonly CLOSED = 3;
      static last: FakeWs | undefined;
      readyState = 0;
      readonly sent: Array<{ readonly type: string; readonly id?: string }> = [];
      private readonly listeners = new Map<string, Set<Listener>>();

      constructor(_url: string) {
        FakeWs.last = this;
        queueMicrotask(() => {
          this.readyState = FakeWs.OPEN;
          this.emit("open", {});
        });
      }
      addEventListener(type: string, fn: Listener): void {
        const set = this.listeners.get(type) ?? new Set();
        set.add(fn);
        this.listeners.set(type, set);
      }
      removeEventListener(type: string, fn: Listener): void {
        this.listeners.get(type)?.delete(fn);
      }
      send(data: string): void {
        this.sent.push(JSON.parse(data) as { type: string; id?: string });
      }
      close(): void {
        if (this.readyState === FakeWs.CLOSED) return;
        this.readyState = FakeWs.CLOSED;
        this.emit("close", { code: 1000, reason: "closed" });
      }
      serverSend(frame: unknown): void {
        this.emit("message", { data: JSON.stringify(frame) });
      }
      private emit(
        type: string,
        ev: { readonly data?: unknown; readonly code?: number; readonly reason?: string },
      ): void {
        for (const fn of this.listeners.get(type) ?? []) fn(ev);
      }
    }

    vi.stubGlobal("WebSocket", FakeWs);
    vi.stubGlobal("location", { protocol: "http:", host: "harness.test" });
    const scope = di.Scope.createRoot();
    const directScope = di.Scope.createRoot();
    try {
      scope.provideAll([
        webTransport.WebTransportConnection,
        [transport.TransportClient, webTransport.WebTransportClient],
        rpc.RpcClientService,
        stream.StreamClientService,
        stateSync.StateSyncClientService,
        gatewayUi.UiGatewayService,
      ]);
      const conn = scope.get(webTransport.WebTransportConnection);
      const gw = scope.get(gatewayUi.UiGatewayService);

      expect("role" in conn).toBe(false);
      expect(conn.readyPayload.value).toBeUndefined();
      expect(gw.role.value).toBe("observer");
      expect(gw.connected.value).toBe(false);

      await conn.connect();
      const ws = FakeWs.last!;
      const hello = ws.sent.find((f) => f.type === "hello")!;
      expect(conn.readyPayload.value).toBeUndefined();
      expect(gw.role.value).toBe("observer");
      expect(gw.connected.value).toBe(true);

      ws.serverSend({ type: "ready", id: hello.id, surfaceId: "s1", role: "owner", extra: 42 });
      expect(conn.readyPayload.value).toEqual({ surfaceId: "s1", role: "owner", extra: 42 });
      expect(gw.role.value).toBe("owner");

      ws.close();
      expect(conn.readyPayload.value).toBeUndefined();
      expect(gw.role.value).toBe("observer");
      expect(gw.connected.value).toBe(false);

      // Without WebTransportConnection (unit/direct tests), UiGatewayService defaults to owner + connected
      const directTransportServer = new transport.RootServerTransport();
      directScope.provideAll([
        [
          transport.TransportClient,
          di.createDescriptor(directTransport.DirectTransportClient, directTransportServer),
        ],
        rpc.RpcClientService,
        stream.StreamClientService,
        stateSync.StateSyncClientService,
        gatewayUi.UiGatewayService,
      ]);
      const directGw = directScope.get(gatewayUi.UiGatewayService);
      expect(directGw.role.value).toBe("owner");
      expect(directGw.connected.value).toBe(true);
    } finally {
      directScope.dispose();
      scope.dispose();
      vi.unstubAllGlobals();
    }
  });
});

describe("useFsHandlers + HarnessFsProvider end-to-end", () => {
  it("hides HarnessFsProvider from @harness/fs/ui public exports", () => {
    expect("HarnessFsProvider" in fsUiIndex).toBe(false);
    expect(typeof fsUiIndex.useHarnessFsProvider).toBe("function");
  });

  it("validates wire paths, enforces harness mismatch and authorize hook, clamps observer write via UiGatewayService.role, and avoids implicit connect", async () => {
    const serverScope = di.Scope.createRoot({ id: "z-server" });
    const clientScope = di.Scope.createRoot({ id: "x-client" });

    try {
      const authorizedCalls: string[] = [];
      serverScope.provideAll([
        [transport.ServerTransport, transport.RootServerTransport],
        rpc.RpcServerService,
        stream.StreamServerService,
        di.createDescriptor(fsNode.NodeFsService, { overrideId: "fsi_e2e" }),
        fsMod.FsService,
      ]);
      serverScope.setup(() => {
        fsNodeSetups.useLocalOsFsProvider({ harnessId: H1 });
        fsSetups.useFsHandlers({
          harnessId: H1,
          authorize(op, p) {
            authorizedCalls.push(`${op}:${p.display}`);
            if (p.display.endsWith("forbidden.txt")) {
              throw new fsMod.FsError(
                fsMod.FsPermissionError.create({ path: p }),
                "Denied by policy",
              );
            }
          },
        });
      });
      await serverScope.ready();

      const serverTransport = serverScope.get(transport.ServerTransport) as InstanceType<
        TransportModule["RootServerTransport"]
      >;
      const harnessScope = clientScope.createChild({ id: `harness:${H1}` });
      harnessScope.provideAll([
        [
          transport.TransportClient,
          di.createDescriptor(directTransport.DirectTransportClient, serverTransport),
        ],
        rpc.RpcClientService,
        stream.StreamClientService,
      ]);
      await harnessScope.ready();

      const harnessStatus = reactivityMod.shallowRef<"idle" | "connected">("idle");
      const gatewayConnected = reactivityMod.shallowRef(true);
      const gatewayRole = reactivityMod.shallowRef<"owner" | "observer">("observer");
      const scopeSpy = vi.fn(() => harnessScope);

      const fakeGateway = {
        role: reactivityMod.computed(() => gatewayRole.value),
        connected: reactivityMod.computed(() => gatewayConnected.value),
        catalog: reactivityMod.computed(() => ({
          defaultHarnessId: H1,
          items: [{ harnessId: H1, name: "Local", kind: "local", status: harnessStatus.value }],
        })),
        harnesses: reactivityMod.computed(() => [
          { harnessId: H1, name: "Local", kind: "local", status: harnessStatus.value },
        ]),
        scope: scopeSpy,
      } as unknown as import("../../packages/gateway/src/ui/index.ts").UiGatewayService;

      clientScope.provideAll([
        di.createDescriptor(fsMod.FsService, { allowFallbackForwarding: true }),
      ]);
      const clientFs = clientScope.get(fsMod.FsService);
      const provider = new fsHarnessProvider.HarnessFsProvider(fakeGateway, {
        resubscribeDebounceMs: 25,
        reconnectInitialDelayMs: 30,
      });
      clientScope.run(() => clientFs.useProvider(provider));

      const dirPath = fsMod.OsFsPath.create({ harnessId: H1, path: workDir });
      const filePath = dirPath.join("hello.txt");

      // 1. Offline / idle harness: capabilities() must NOT call gateway.scope() or trigger connect
      const offlineCaps = await clientFs.capabilities(filePath);
      expect(offlineCaps).toEqual({ read: false, write: false, watch: false, listDir: false });
      expect(scopeSpy).not.toHaveBeenCalled();

      // 2. Unknown harness throws FsOfflineError({ notFound: true })
      const unknownPath = fsMod.OsFsPath.create({ harnessId: H2, path: workDir });
      const unknownErr = await clientFs.capabilities(unknownPath).catch((e: unknown) => e);
      expect(unknownErr).toBeInstanceOf(fsMod.FsError);
      expect((unknownErr as InstanceType<FsModule["FsError"]>).reason).toBeInstanceOf(
        fsMod.FsOfflineError,
      );
      expect(
        ((unknownErr as InstanceType<FsModule["FsError"]>).reason as InstanceType<
          FsModule["FsOfflineError"]
        >).notFound,
      ).toBe(true);

      // 3. Connected as observer: write is clamped to false while preserving read/watch/listDir
      harnessStatus.value = "connected";
      const observerCaps = await clientFs.capabilities(filePath);
      expect(observerCaps).toEqual({ read: true, write: false, watch: true, listDir: true });

      // 4. Disconnected gateway transport returns offline capabilities without calling RPC
      gatewayConnected.value = false;
      expect(await clientFs.capabilities(filePath)).toEqual({
        read: false,
        write: false,
        watch: false,
        listDir: false,
      });
      gatewayConnected.value = true;

      // 5. Connected as owner: full capabilities + CRUD (write create, mkdir, stat.writable, readStream)
      gatewayRole.value = "owner";
      const ownerCaps = await clientFs.capabilities(filePath);
      expect(ownerCaps).toEqual({ read: true, write: true, watch: true, listDir: true });

      await clientFs.mkdir(dirPath.join("sub", "deep"));
      expect((await clientFs.stat(dirPath.join("sub", "deep"))).type).toBe("directory");

      const written = await clientFs.write(filePath, new TextEncoder().encode("abc"), {
        create: true,
        overwrite: false,
      });
      expect(written.size).toBe(3);
      const ownerStat = await clientFs.stat(filePath);
      expect(ownerStat.writable).toBe(true);

      // Observer sees stat().writable === false
      gatewayRole.value = "observer";
      expect((await clientFs.stat(filePath)).writable).toBe(false);
      gatewayRole.value = "owner";

      const readRes = await clientFs.read(filePath);
      expect(new TextDecoder().decode(readRes.bytes)).toBe("abc");

      // authorize policy hook blocks forbidden.txt with FsPermissionError (required path)
      const forbiddenPath = dirPath.join("forbidden.txt");
      const forbiddenErr = await clientFs.stat(forbiddenPath).catch((e: unknown) => e);
      expect(forbiddenErr).toBeInstanceOf(fsMod.FsError);
      const forbiddenReason = (forbiddenErr as InstanceType<FsModule["FsError"]>).reason;
      expect(forbiddenReason).toBeInstanceOf(fsMod.FsPermissionError);
      expect(
        (forbiddenReason as InstanceType<FsModule["FsPermissionError"]>).path.equals(forbiddenPath),
      ).toBe(true);
      expect(authorizedCalls.some((c) => c.startsWith("write:"))).toBe(true);

      // readStream on missing file round-trips FsNotFoundError reason with required path
      const missingPath = dirPath.join("missing.txt");
      const streamErr = await clientFs.readStream(missingPath).catch((e: unknown) => e);
      expect(streamErr).toBeInstanceOf(fsMod.FsError);
      expect((streamErr as InstanceType<FsModule["FsError"]>).reason).toBeInstanceOf(
        fsMod.FsNotFoundError,
      );
      expect(
        ((streamErr as InstanceType<FsModule["FsError"]>).reason as InstanceType<
          FsModule["FsNotFoundError"]
        >).path.equals(missingPath),
      ).toBe(true);

      // Cross-harness rename rejected locally as FsCrossTargetError (required from & to)
      const crossErr = await clientFs.rename(filePath, unknownPath).catch((e: unknown) => e);
      expect(crossErr).toBeInstanceOf(fsMod.FsError);
      const crossReason = (crossErr as InstanceType<FsModule["FsError"]>).reason;
      expect(crossReason).toBeInstanceOf(fsMod.FsCrossTargetError);
      expect((crossReason as InstanceType<FsModule["FsCrossTargetError"]>).from.equals(filePath)).toBe(
        true,
      );
      expect(
        (crossReason as InstanceType<FsModule["FsCrossTargetError"]>).to.equals(unknownPath),
      ).toBe(true);

      // Host-platform mismatch on LocalOsFsProvider rejects with FsInvalidPathError
      const wrongHostPath = fsMod.OsFsPath.create({
        harnessId: H1,
        path: process.platform === "win32" ? "/posix/only" : "C:\\Windows\\win.ini",
      });
      const wrongHostCapsErr = await clientFs.capabilities(wrongHostPath).catch((e: unknown) => e);
      expect(wrongHostCapsErr).toBeInstanceOf(fsMod.FsError);
      expect((wrongHostCapsErr as InstanceType<FsModule["FsError"]>).reason).toBeInstanceOf(
        fsMod.FsInvalidPathError,
      );
      const wrongHostStatErr = await clientFs.stat(wrongHostPath).catch((e: unknown) => e);
      expect(wrongHostStatErr).toBeInstanceOf(fsMod.FsError);
      expect((wrongHostStatErr as InstanceType<FsModule["FsError"]>).reason).toBeInstanceOf(
        fsMod.FsInvalidPathError,
      );

      // Direct wire call with unnormalized OsFsPath, stale platform field, or wrong harness is rejected with FsInvalidPathError
      const directClient = harnessScope.get(transport.TransportClient);
      const badWireRes = await directClient.call("rpc:fs.stat", {
        body: JSON.stringify({
          path: {
            $variants: ["core:fs:path", "core:fs:os"],
            harnessId: H1,
            path: `${workDir}//../escape`,
          },
        }),
      });
      const badParsed = variants.deserializeValue(JSON.parse(badWireRes as string)) as {
        ok: boolean;
        reason: unknown;
      };
      expect(badParsed.ok).toBe(false);
      expect(badParsed.reason).toBeInstanceOf(fsMod.FsInvalidPathError);

      const stalePlatformRes = await directClient.call("rpc:fs.stat", {
        body: JSON.stringify({
          path: {
            $variants: ["core:fs:path", "core:fs:os"],
            harnessId: H1,
            platform: "posix",
            path: workDir,
          },
        }),
      });
      const stalePlatformParsed = variants.deserializeValue(
        JSON.parse(stalePlatformRes as string),
      ) as {
        ok: boolean;
        reason: unknown;
      };
      expect(stalePlatformParsed.ok).toBe(false);
      expect(stalePlatformParsed.reason).toBeInstanceOf(fsMod.FsInvalidPathError);

      const wrongHarnessRes = await directClient.call("rpc:fs.stat", {
        body: JSON.stringify(variants.serializeValue({ path: unknownPath })),
      });
      const wrongParsed = variants.deserializeValue(JSON.parse(wrongHarnessRes as string)) as {
        ok: boolean;
        reason: unknown;
      };
      expect(wrongParsed.ok).toBe(false);
      expect(wrongParsed.reason).toBeInstanceOf(fsMod.FsInvalidPathError);

      provider.dispose();
    } finally {
      clientScope.dispose();
      serverScope.dispose();
    }
  });

  it("suppresses spurious reset on controlled watch re-subscribe but emits reset on error reconnect", async () => {
    const serverScope = di.Scope.createRoot({ id: "watch-mux-server" });
    const clientScope = di.Scope.createRoot({ id: "watch-mux-client" });

    try {
      let streamOpenCount = 0;
      const streamControllers: Array<{
        push: (ev: import("../../packages/fs/src/index.ts").FsWatchEvent) => void;
        fail: (err: Error) => void;
        close: () => void;
      }> = [];

      serverScope.provideAll([
        [transport.ServerTransport, transport.RootServerTransport],
        rpc.RpcServerService,
        stream.StreamServerService,
      ]);

      serverScope.run(() => {
        di.inject(rpc.RpcServerService).useHandlers(fsMod.FsRpcContract, {
          capabilities: async () => ({
            ok: true as const,
            value: { read: true, write: true, watch: true, listDir: true },
          }),
        });
        di.inject(stream.StreamServerService).useHandlers(fsMod.FsStreamContract, {
          async *watch(_input, ctx) {
            streamOpenCount += 1;
            const queue: Array<import("../../packages/fs/src/index.ts").FsWatchEvent> = [];
            let err: Error | undefined;
            let ended = false;
            let wake: (() => void) | undefined;
            const notify = () => {
              const fn = wake;
              wake = undefined;
              fn?.();
            };
            streamControllers.push({
              push: (ev) => {
                queue.push(ev);
                notify();
              },
              fail: (e) => {
                err = e;
                notify();
              },
              close: () => {
                ended = true;
                notify();
              },
            });
            ctx.signal?.addEventListener("abort", notify, { once: true });
            while (!ctx.signal?.aborted) {
              if (queue.length > 0) {
                yield queue.shift()!;
                continue;
              }
              if (err) throw err;
              if (ended) return;
              await new Promise<void>((resolve) => {
                wake = resolve;
              });
            }
          },
        });
      });
      await serverScope.ready();

      const serverTransport = serverScope.get(transport.ServerTransport) as InstanceType<
        TransportModule["RootServerTransport"]
      >;
      const harnessScope = clientScope.createChild({ id: `harness:${H1}` });
      harnessScope.provideAll([
        [
          transport.TransportClient,
          di.createDescriptor(directTransport.DirectTransportClient, serverTransport),
        ],
        rpc.RpcClientService,
        stream.StreamClientService,
      ]);
      await harnessScope.ready();

      const fakeGateway = {
        role: reactivityMod.computed(() => "owner" as const),
        connected: reactivityMod.computed(() => true),
        catalog: reactivityMod.computed(() => ({
          defaultHarnessId: H1,
          items: [{ harnessId: H1, name: "Local", kind: "local", status: "connected" as const }],
        })),
        harnesses: reactivityMod.computed(() => [
          { harnessId: H1, name: "Local", kind: "local", status: "connected" as const },
        ]),
        scope: () => harnessScope,
      } as unknown as import("../../packages/gateway/src/ui/index.ts").UiGatewayService;

      const provider = new fsHarnessProvider.HarnessFsProvider(fakeGateway, {
        resubscribeDebounceMs: 20,
        reconnectInitialDelayMs: 25,
      });

      const fileA = fsMod.OsFsPath.create({ harnessId: H1, path: "/repo/a.ts" });
      const fileB = fsMod.OsFsPath.create({ harnessId: H1, path: "/repo/b.ts" });

      const eventsA: Array<import("../../packages/fs/src/index.ts").FsWatchEvent> = [];
      const acA = new AbortController();
      const pumpA = (async () => {
        for await (const ev of provider.watch([{ path: fileA, recursive: false }], acA.signal)) {
          eventsA.push(ev);
        }
      })().catch(() => {});

      for (let i = 0; i < 100 && streamOpenCount < 1; i++) {
        await new Promise((r) => setTimeout(r, 10));
      }
      expect(streamOpenCount).toBe(1);

      const acB = new AbortController();
      const pumpB = (async () => {
        for await (const _ev of provider.watch([{ path: fileB, recursive: false }], acB.signal)) {
          // drain
        }
      })().catch(() => {});

      for (let i = 0; i < 100 && streamOpenCount < 2; i++) {
        await new Promise((r) => setTimeout(r, 10));
      }
      expect(streamOpenCount).toBe(2);
      expect(eventsA.filter((e) => e.type === "reset")).toHaveLength(0);

      streamControllers[1]!.fail(new Error("WebSocket connection lost"));
      for (let i = 0; i < 100 && eventsA.filter((e) => e.type === "reset").length === 0; i++) {
        await new Promise((r) => setTimeout(r, 15));
      }
      expect(streamOpenCount).toBeGreaterThanOrEqual(3);
      expect(eventsA.some((e) => e.type === "reset" && e.path.equals(fileA))).toBe(true);

      acA.abort();
      acB.abort();
      await Promise.all([pumpA, pumpB]);
      provider.dispose();
    } finally {
      clientScope.dispose();
      serverScope.dispose();
    }
  });

  it("reconciles watch target additions immediately on leading edge and coalesces rapid follow-up bursts", async () => {
    const serverScope = di.Scope.createRoot({ id: "watch-mux-leading-server" });
    const clientScope = di.Scope.createRoot({ id: "watch-mux-leading-client" });

    try {
      const openedTargetSets: string[][] = [];

      serverScope.provideAll([
        [transport.ServerTransport, transport.RootServerTransport],
        rpc.RpcServerService,
        stream.StreamServerService,
      ]);
      serverScope.run(() => {
        di.inject(rpc.RpcServerService).useHandlers(fsMod.FsRpcContract, {
          capabilities: async () => ({
            ok: true as const,
            value: { read: true, write: true, watch: true, listDir: true },
          }),
        });
        di.inject(stream.StreamServerService).useHandlers(fsMod.FsStreamContract, {
          watch(input, ctx) {
            openedTargetSets.push(input.targets.map((t) => t.path.key));
            return {
              [Symbol.asyncIterator]() {
                return {
                  next() {
                    return new Promise((resolve) => {
                      if (ctx.signal?.aborted) {
                        resolve({ value: undefined, done: true });
                        return;
                      }
                      ctx.signal?.addEventListener(
                        "abort",
                        () => resolve({ value: undefined, done: true }),
                        { once: true },
                      );
                    });
                  },
                };
              },
            };
          },
        });
      });
      await serverScope.ready();

      const serverTransport = serverScope.get(transport.ServerTransport) as InstanceType<
        TransportModule["RootServerTransport"]
      >;
      const harnessScope = clientScope.createChild({ id: `harness:${H1}` });
      harnessScope.provideAll([
        [
          transport.TransportClient,
          di.createDescriptor(directTransport.DirectTransportClient, serverTransport),
        ],
        rpc.RpcClientService,
        stream.StreamClientService,
      ]);
      await harnessScope.ready();

      const fakeGateway = {
        role: reactivityMod.computed(() => "owner" as const),
        connected: reactivityMod.computed(() => true),
        catalog: reactivityMod.computed(() => ({
          defaultHarnessId: H1,
          items: [{ harnessId: H1, name: "Local", kind: "local", status: "connected" as const }],
        })),
        harnesses: reactivityMod.computed(() => [
          { harnessId: H1, name: "Local", kind: "local", status: "connected" as const },
        ]),
        scope: () => harnessScope,
      } as unknown as import("../../packages/gateway/src/ui/index.ts").UiGatewayService;

      const provider = new fsHarnessProvider.HarnessFsProvider(fakeGateway, {
        resubscribeDebounceMs: 120,
        reconnectInitialDelayMs: 50,
      });

      const fileA = fsMod.OsFsPath.create({ harnessId: H1, path: "/repo/a.ts" });
      const fileB = fsMod.OsFsPath.create({ harnessId: H1, path: "/repo/b.ts" });
      const fileC = fsMod.OsFsPath.create({ harnessId: H1, path: "/repo/c.ts" });
      const fileD = fsMod.OsFsPath.create({ harnessId: H1, path: "/repo/d.ts" });

      const acA = new AbortController();
      const pumpA = (async () => {
        for await (const _ev of provider.watch([{ path: fileA, recursive: false }], acA.signal)) {
          // drain
        }
      })().catch(() => {});

      for (let i = 0; i < 50 && openedTargetSets.length < 1; i++) {
        await new Promise((r) => setTimeout(r, 5));
      }
      expect(openedTargetSets).toHaveLength(1);

      // Wait past the debounce window so the next target addition triggers immediately on leading edge.
      await new Promise((r) => setTimeout(r, 135));

      const acB = new AbortController();
      const pumpB = (async () => {
        for await (const _ev of provider.watch([{ path: fileB, recursive: false }], acB.signal)) {
          // drain
        }
      })().catch(() => {});

      // Leading edge should open immediately (well before the 120ms debounce window).
      const leadingStart = Date.now();
      for (let i = 0; i < 20 && openedTargetSets.length < 2; i++) {
        await new Promise((r) => setTimeout(r, 2));
      }
      expect(openedTargetSets).toHaveLength(2);
      expect(Date.now() - leadingStart).toBeLessThan(100);
      expect(openedTargetSets[1]).toEqual([fileA.key, fileB.key]);

      // Rapid follow-up additions within the debounce window coalesce into a single trailing stream.
      const acC = new AbortController();
      const acD = new AbortController();
      const pumpC = (async () => {
        for await (const _ev of provider.watch([{ path: fileC, recursive: false }], acC.signal)) {
          // drain
        }
      })().catch(() => {});
      const pumpD = (async () => {
        for await (const _ev of provider.watch([{ path: fileD, recursive: false }], acD.signal)) {
          // drain
        }
      })().catch(() => {});

      for (let i = 0; i < 60 && openedTargetSets.length < 3; i++) {
        await new Promise((r) => setTimeout(r, 10));
      }
      expect(openedTargetSets).toHaveLength(3);
      expect(openedTargetSets[2]).toEqual([fileA.key, fileB.key, fileC.key, fileD.key]);

      acA.abort();
      acB.abort();
      acC.abort();
      acD.abort();
      await Promise.all([pumpA, pumpB, pumpC, pumpD]);
      provider.dispose();
    } finally {
      clientScope.dispose();
      serverScope.dispose();
    }
  });

  it("parks disconnected SSH watches without implicit reconnect probes and fails immediately on non-retryable gateway errors", async () => {
    const serverScope = di.Scope.createRoot({ id: "ssh-watch-server" });
    const clientScope = di.Scope.createRoot({ id: "ssh-watch-client" });

    try {
      let capCalls = 0;
      let streamOpens = 0;
      let failNextWith: Error | undefined;
      const failHandles: Array<(err: Error) => void> = [];

      serverScope.provideAll([
        [transport.ServerTransport, transport.RootServerTransport],
        rpc.RpcServerService,
        stream.StreamServerService,
      ]);
      serverScope.run(() => {
        di.inject(rpc.RpcServerService).useHandlers(fsMod.FsRpcContract, {
          capabilities: async () => {
            capCalls += 1;
            return {
              ok: true as const,
              value: { read: true, write: true, watch: true, listDir: true },
            };
          },
        });
        di.inject(stream.StreamServerService).useHandlers(fsMod.FsStreamContract, {
          async *watch(_input, ctx) {
            streamOpens += 1;
            if (failNextWith) {
              const err = failNextWith;
              failNextWith = undefined;
              throw err;
            }
            const queue: Array<import("../../packages/fs/src/index.ts").FsWatchEvent> = [];
            let failure: Error | undefined;
            let wake: (() => void) | undefined;
            failHandles.push((err) => {
              failure = err;
              wake?.();
            });
            ctx.signal?.addEventListener("abort", () => wake?.(), { once: true });
            while (!ctx.signal?.aborted) {
              if (queue.length > 0) {
                yield queue.shift()!;
                continue;
              }
              if (failure) throw failure;
              await new Promise<void>((resolve) => {
                wake = resolve;
              });
            }
          },
        });
      });
      await serverScope.ready();

      const serverTransport = serverScope.get(transport.ServerTransport) as InstanceType<
        TransportModule["RootServerTransport"]
      >;
      const harnessScope = clientScope.createChild({ id: `harness:${H1}` });
      harnessScope.provideAll([
        [
          transport.TransportClient,
          di.createDescriptor(directTransport.DirectTransportClient, serverTransport),
        ],
        rpc.RpcClientService,
        stream.StreamClientService,
      ]);
      await harnessScope.ready();

      const sshStatus = reactivityMod.shallowRef<"connected" | "error">("connected");
      const fakeGateway = {
        role: reactivityMod.computed(() => "owner" as const),
        connected: reactivityMod.computed(() => true),
        catalog: reactivityMod.computed(() => ({
          defaultHarnessId: H2,
          items: [{ harnessId: H1, name: "Remote SSH", kind: "ssh", status: sshStatus.value }],
        })),
        harnesses: reactivityMod.computed(() => [
          { harnessId: H1, name: "Remote SSH", kind: "ssh", status: sshStatus.value },
        ]),
        scope: () => harnessScope,
      } as unknown as import("../../packages/gateway/src/ui/index.ts").UiGatewayService;

      const provider = new fsHarnessProvider.HarnessFsProvider(fakeGateway, {
        resubscribeDebounceMs: 15,
        reconnectInitialDelayMs: 20,
      });

      const filePath = fsMod.OsFsPath.create({ harnessId: H1, path: "/repo/ssh.ts" });
      const events: Array<import("../../packages/fs/src/index.ts").FsWatchEvent> = [];
      const ac = new AbortController();
      const pump = (async () => {
        for await (const ev of provider.watch([{ path: filePath, recursive: false }], ac.signal)) {
          events.push(ev);
        }
      })().catch(() => {});

      for (let i = 0; i < 100 && streamOpens < 1; i++) {
        await new Promise((r) => setTimeout(r, 10));
      }
      expect(streamOpens).toBe(1);

      sshStatus.value = "error";
      failHandles[0]!(new Error("SSH connection dropped"));
      await new Promise((r) => setTimeout(r, 120));
      expect(capCalls).toBe(0);
      expect(streamOpens).toBe(1);

      sshStatus.value = "connected";
      for (let i = 0; i < 100 && events.filter((e) => e.type === "reset").length === 0; i++) {
        await new Promise((r) => setTimeout(r, 15));
      }
      expect(capCalls).toBe(1);
      expect(streamOpens).toBe(2);
      expect(events.some((e) => e.type === "reset" && e.path.equals(filePath))).toBe(true);

      ac.abort();
      await pump;

      failNextWith = new Error(`Unknown harnessId: ${H1}`);
      const opensBefore = streamOpens;
      const iter = provider.watch([{ path: filePath, recursive: false }])[Symbol.asyncIterator]();
      const nonRetryableErr = await iter.next().catch((e: unknown) => e);
      expect(nonRetryableErr).toBeInstanceOf(fsMod.FsError);
      expect((nonRetryableErr as InstanceType<FsModule["FsError"]>).reason).toBeInstanceOf(
        fsMod.FsOfflineError,
      );
      expect(
        ((nonRetryableErr as InstanceType<FsModule["FsError"]>).reason as InstanceType<
          FsModule["FsOfflineError"]
        >).notFound,
      ).toBe(true);
      await new Promise((r) => setTimeout(r, 80));
      expect(streamOpens).toBe(opensBefore + 1);

      provider.dispose();
    } finally {
      clientScope.dispose();
      serverScope.dispose();
    }
  });

  it("caches OsFsPath capabilities per (harnessId, executorId), deduplicates in-flight RPCs, clamps by role dynamically, and invalidates on disconnect", async () => {
    const serverScope = di.Scope.createRoot({ id: "caps-cache-server" });
    const clientScope = di.Scope.createRoot({ id: "caps-cache-client" });

    class CustomVirtualPath extends fsMod.FsPath {
      declare readonly docId: string;
      declare readonly basename: string;
      declare readonly display: string;
    }
    variants.variant("test:fs:caps-cache-virtual")(CustomVirtualPath);

    try {
      let capCalls = 0;
      let nextCaps = { read: true, write: true, watch: true, listDir: true };
      let holdNext: Promise<void> | undefined;

      serverScope.provideAll([
        [transport.ServerTransport, transport.RootServerTransport],
        rpc.RpcServerService,
        stream.StreamServerService,
      ]);
      serverScope.run(() => {
        di.inject(rpc.RpcServerService).useHandlers(fsMod.FsRpcContract, {
          capabilities: async () => {
            capCalls += 1;
            const gate = holdNext;
            holdNext = undefined;
            if (gate) await gate;
            return {
              ok: true as const,
              value: { ...nextCaps },
            };
          },
        });
      });
      await serverScope.ready();

      const serverTransport = serverScope.get(transport.ServerTransport) as InstanceType<
        TransportModule["RootServerTransport"]
      >;
      const harnessScope = clientScope.createChild({ id: `harness:${H1}` });
      harnessScope.provideAll([
        [
          transport.TransportClient,
          di.createDescriptor(directTransport.DirectTransportClient, serverTransport),
        ],
        rpc.RpcClientService,
        stream.StreamClientService,
      ]);
      await harnessScope.ready();

      const harnessStatus = reactivityMod.shallowRef<"connected" | "error">("connected");
      const gatewayConnected = reactivityMod.shallowRef(true);
      const gatewayRole = reactivityMod.shallowRef<"owner" | "observer">("owner");
      const fakeGateway = {
        role: reactivityMod.computed(() => gatewayRole.value),
        connected: reactivityMod.computed(() => gatewayConnected.value),
        catalog: reactivityMod.computed(() => ({
          defaultHarnessId: H1,
          items: [{ harnessId: H1, name: "Local", kind: "local", status: harnessStatus.value }],
        })),
        harnesses: reactivityMod.computed(() => [
          { harnessId: H1, name: "Local", kind: "local", status: harnessStatus.value },
        ]),
        scope: () => harnessScope,
      } as unknown as import("../../packages/gateway/src/ui/index.ts").UiGatewayService;

      const provider = new fsHarnessProvider.HarnessFsProvider(fakeGateway);
      const execId = "ssh:dev-box" as import("../../packages/fs/src/index.ts").FsExecutorId;
      const fileA = fsMod.OsFsPath.create({ harnessId: H1, path: "/repo/a.ts" });
      const fileB = fsMod.OsFsPath.create({ harnessId: H1, path: "/repo/b.ts" });
      const fileExecA = fsMod.OsFsPath.create({
        harnessId: H1,
        executorId: execId,
        path: "/work/a.ts",
      });
      const fileExecB = fsMod.OsFsPath.create({
        harnessId: H1,
        executorId: execId,
        path: "/work/b.ts",
      });
      const customPath = CustomVirtualPath.create({
        harnessId: H1,
        docId: "d1",
        basename: "d1.txt",
        display: "virtual://d1",
      });

      // Concurrent calls for distinct OsFsPath files on same (harnessId, executorId) share one RPC;
      // aborting one caller does not cancel the other caller.
      const gate = Promise.withResolvers<void>();
      holdNext = gate.promise;
      const abortOne = new AbortController();
      const p1 = provider.capabilities(fileA, abortOne.signal);
      const p2 = provider.capabilities(fileB);
      abortOne.abort(new Error("caller-cancelled"));
      await expect(p1).rejects.toThrow("caller-cancelled");
      gate.resolve();
      expect(await p2).toEqual({ read: true, write: true, watch: true, listDir: true });
      expect(capCalls).toBe(1);

      // Subsequent OsFsPath calls on the same (harnessId, executorId) hit cache with 0 extra RPCs,
      // and dynamic role switches take effect immediately without stale write.
      expect(await provider.capabilities(fileA)).toEqual({
        read: true,
        write: true,
        watch: true,
        listDir: true,
      });
      gatewayRole.value = "observer";
      expect(await provider.capabilities(fileB)).toEqual({
        read: true,
        write: false,
        watch: true,
        listDir: true,
      });
      gatewayRole.value = "owner";
      expect(await provider.capabilities(fileB)).toEqual({
        read: true,
        write: true,
        watch: true,
        listDir: true,
      });
      expect(capCalls).toBe(1);

      // Distinct executorId caches separately; negative/offline (all-false) capabilities are NOT cached.
      nextCaps = { read: false, write: false, watch: false, listDir: false };
      expect(await provider.capabilities(fileExecA)).toEqual({
        read: false,
        write: false,
        watch: false,
        listDir: false,
      });
      expect(capCalls).toBe(2);
      nextCaps = { read: true, write: true, watch: false, listDir: true };
      expect(await provider.capabilities(fileExecA)).toEqual({
        read: true,
        write: true,
        watch: false,
        listDir: true,
      });
      expect(await provider.capabilities(fileExecB)).toEqual({
        read: true,
        write: true,
        watch: false,
        listDir: true,
      });
      expect(capCalls).toBe(3);

      // Non-OsFsPath custom FsPath variants are never cached.
      expect(await provider.capabilities(customPath)).toEqual({
        read: true,
        write: true,
        watch: false,
        listDir: true,
      });
      expect(await provider.capabilities(customPath)).toEqual({
        read: true,
        write: true,
        watch: false,
        listDir: true,
      });
      expect(capCalls).toBe(5);

      // Harness leaving connected invalidates cache so reconnect fetches fresh capabilities.
      nextCaps = { read: true, write: false, watch: true, listDir: true };
      harnessStatus.value = "error";
      expect(await provider.capabilities(fileA)).toEqual({
        read: false,
        write: false,
        watch: false,
        listDir: false,
      });
      expect(capCalls).toBe(5);
      harnessStatus.value = "connected";
      expect(await provider.capabilities(fileA)).toEqual({
        read: true,
        write: false,
        watch: true,
        listDir: true,
      });
      expect(capCalls).toBe(6);

      // Gateway disconnect also invalidates cache immediately.
      nextCaps = { read: true, write: true, watch: true, listDir: true };
      gatewayConnected.value = false;
      gatewayConnected.value = true;
      expect(await provider.capabilities(fileA)).toEqual({
        read: true,
        write: true,
        watch: true,
        listDir: true,
      });
      expect(capCalls).toBe(7);

      provider.dispose();
    } finally {
      clientScope.dispose();
      serverScope.dispose();
    }
  });

  it("wires FsService, NodeFsService, LocalOsFsProvider, and useFsHandlers in apps/web createServerScope()", async () => {
    vi.stubEnv("HARNESS_DATA_DIR", ":memory:");
    vi.stubEnv("HARNESS_SECRET_STORAGE_KEY_FILE", undefined);
    vi.stubEnv("ANTHROPIC_AUTH_TOKEN", undefined);
    vi.stubEnv("DEEPSEEK_API_KEY", undefined);
    const [web, identityMod] = await Promise.all([
      harness.load<typeof import("../../apps/web/src/server/scope.ts")>(
        "/apps/web/src/server/scope.ts",
      ),
      harness.load<typeof import("../../packages/harness-identity/src/index.ts")>(
        "/packages/harness-identity/src/index.ts",
      ),
    ]);
    const root = web.createServerScope();
    try {
      await root.ready();
      const selfId = root.get(identityMod.HarnessIdentityService).id;
      const fs = root.get(fsMod.FsService);
      const dirPath = fsMod.OsFsPath.create({ harnessId: selfId, path: workDir });

      const caps = await fs.capabilities(dirPath);
      expect(caps).toEqual({ read: true, write: true, watch: true, listDir: true });

      const filePath = dirPath.join("web-scope.txt");
      await fs.write(filePath, new TextEncoder().encode("ok"), { create: true, overwrite: false });

      const serverTransport = root.get(transport.ServerTransport) as InstanceType<
        TransportModule["RootServerTransport"]
      >;
      const clientScope = di.Scope.createRoot();
      try {
        clientScope.provideAll([
          [
            transport.TransportClient,
            di.createDescriptor(directTransport.DirectTransportClient, serverTransport),
          ],
          rpc.RpcClientService,
        ]);
        const fsClient = clientScope.run(() =>
          di.inject(rpc.RpcClientService).use(fsMod.FsRpcContract),
        );
        const statOutcome = await fsClient.stat({ path: filePath });
        expect(statOutcome.ok).toBe(true);
        if (statOutcome.ok) {
          expect(statOutcome.value.type).toBe("file");
          expect(statOutcome.value.size).toBe(2);
          expect(statOutcome.value.writable).toBe(true);
        }
        const capsOutcome = await fsClient.capabilities({ path: filePath });
        expect(capsOutcome.ok).toBe(true);
        if (capsOutcome.ok) {
          expect(capsOutcome.value).toEqual({ read: true, write: true, watch: true, listDir: true });
        }
      } finally {
        clientScope.dispose();
      }
    } finally {
      root.dispose();
      vi.unstubAllEnvs();
    }
  }, 30_000);
});
