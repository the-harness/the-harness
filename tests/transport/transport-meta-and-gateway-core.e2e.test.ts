import { createServer as createHttpServer, request as httpRequest } from "node:http";
import type { AddressInfo } from "node:net";
import { shallowReactive, shallowRef } from "reactivity";
import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";
import {
  handleUriCallbackRequest,
  handleWebviewResourceRequest,
} from "../../packages/vscode-ext-host/src/index.ts";
import {
  AccessAuthority,
  OwnerAccessPrincipal,
  transportAuthorityField,
} from "../../packages/access/src/index.ts";
import { AccessTokenService } from "../../packages/access-token/src/index.ts";
import { createDescriptor, Scope } from "../../packages/di/src/index.ts";
import {
  createGatewayRouter,
  createHarnessRegistry,
  GatewayStateSyncContract,
  type GatewayPeer,
} from "../../packages/gateway/src/index.ts";
import { UiGatewayService, UiGatewayTransport } from "../../packages/gateway/src/ui/index.ts";
import { attachHttpGateway } from "../../packages/gateway/src/web.ts";
import {
  HttpAccessControlService,
  resolveHttpAccessOptions,
} from "../../packages/http-access-control/src/index.ts";
import { formatLoginHtml } from "../../packages/ui-auth/src/login.ts";
import {
  defineRpcContract,
  rpc,
  RpcClientService,
  RpcServerService,
} from "../../packages/rpc/src/index.ts";
import { SqliteService } from "../../packages/sqlite/src/index.ts";
import {
  defineStateSyncContract,
  stateSync,
  StateSyncClientService,
  StateSyncServerService,
  SyncedArrayHost,
} from "../../packages/state-sync/src/index.ts";
import {
  defineStreamContract,
  stream,
  StreamClientService,
  StreamServerService,
} from "../../packages/stream/src/index.ts";
import { DirectTransportClient } from "../../packages/transport-direct/src/index.ts";
import { StdioTransportClient } from "../../packages/transport-stdio/src/client.ts";
import {
  dispatchServerCall,
  dispatchServerStream,
  RootServerTransport,
  ServerTransport,
  TransportClient,
  TransportMeta,
  type TransportCallOptions,
  type TransportPayload,
} from "../../packages/transport/src/index.ts";
import { ExtensibleVariants, variant } from "../../packages/variants/src/index.ts";

class PeerTransportAdapter extends TransportClient {
  private readonly inner: TransportClient;

  constructor(inner: TransportClient) {
    super();
    this.inner = inner;
  }

  override call(route: string, options?: TransportCallOptions): Promise<TransportPayload | void> {
    return this.inner.call(route, options);
  }

  override stream(
    route: string,
    options?: TransportCallOptions,
  ): AsyncIterable<string | Uint8Array> {
    return this.inner.stream(route, options);
  }
}

function rawGet(
  url: string,
  headers: Record<string, string> = {},
): Promise<{ readonly status: number; readonly body: string }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(url, { method: "GET", headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () =>
        resolve({
          status: res.statusCode ?? 0,
          body: Buffer.concat(chunks).toString("utf8"),
        }),
      );
    });
    req.on("error", reject);
    req.end();
  });
}

describe("PR 2 transport, contract, state-sync, and HTTP-free gateway foundation", () => {
  it("chains ancestor-to-target ServerTransport.hooks.dispatch across call, resource, and full stream iteration and rejects duplicate call/stream routes", async () => {
    const callerField = TransportMeta.defineField("test:pr2:caller", z.string());
    const rootScope = Scope.createRoot();
    const childScope = rootScope.createChild();
    try {
      rootScope.provide(ServerTransport, RootServerTransport);
      const rootServer = rootScope.get(ServerTransport);
      childScope.provide(ServerTransport, rootServer.childScope("session-1"));
      const childServer = childScope.get(ServerTransport);

      const events: string[] = [];
      rootScope.run(() => {
        rootServer.hooks.dispatch.use(async (req, next) => {
          events.push(
            `root:before:${req.route}:${req.transport === childServer}:${req.meta.get(callerField)}`,
          );
          await next();
          events.push(`root:after:${req.route}`);
        });
        rootServer.useCall("dup-check", () => "ok");
        expect(() => rootServer.useStream("dup-check", async function* () {})).toThrow(
          /already registered/,
        );
      });

      childScope.run(() => {
        childServer.hooks.dispatch.use(async (req, next) => {
          events.push(`child:before:${req.route}`);
          await next();
          events.push(`child:after:${req.route}`);
        });
        childServer.useCall("rpc:test.call", (_body, _signal, _input, meta) => {
          events.push(`handler:call:${meta.get(callerField)}`);
          return "call-ok";
        });
        childServer.useResource("test.asset", (_input, _signal, meta) => {
          events.push(`handler:resource:${meta.get(callerField)}`);
          return { body: "asset-body", contentType: "text/plain" };
        });
        childServer.useStream("stream:test.items", async function* (_body, _signal, _input, meta) {
          events.push(`handler:stream:start:${meta.get(callerField)}`);
          yield "a";
          events.push("handler:stream:middle");
          yield "b";
          events.push("handler:stream:end");
        });
      });

      const meta = new TransportMeta().set(callerField, "alice");
      const client = new DirectTransportClient(rootServer, meta);
      const scopedDescriptor = client.childScope("session-1");
      const scopedClient = childScope.createInstance(
        scopedDescriptor.ctor,
        ...scopedDescriptor.staticArguments,
      );

      await expect(scopedClient.call("rpc:test.call")).resolves.toBe("call-ok");
      await expect(scopedClient.resource("test.asset")).resolves.toEqual({
        body: "asset-body",
        contentType: "text/plain",
      });

      events.length = 0;
      const iterator = scopedClient.stream("stream:test.items")[Symbol.asyncIterator]();
      await expect(iterator.next()).resolves.toEqual({ value: "a", done: false });
      expect(events).toEqual([
        "root:before:stream:test.items:true:alice",
        "child:before:stream:test.items",
        "handler:stream:start:alice",
      ]);
      await expect(iterator.next()).resolves.toEqual({ value: "b", done: false });
      await expect(iterator.next()).resolves.toEqual({ value: undefined, done: true });
      expect(events).toEqual([
        "root:before:stream:test.items:true:alice",
        "child:before:stream:test.items",
        "handler:stream:start:alice",
        "handler:stream:middle",
        "handler:stream:end",
        "child:after:stream:test.items",
        "root:after:stream:test.items",
      ]);
    } finally {
      rootScope.dispose();
    }
  });

  it("serializes TransportMeta with ExtensibleVariants across StdioTransport x-harness-meta headers", async () => {
        @variant("test:pr2:stdio-tag")
    class TestTag extends ExtensibleVariants.withFields({
      label: z.string(),
    }) {}
    const tagField = TransportMeta.defineField("test:pr2:tag", TestTag.schema());

    const diUrl = new URL("../../packages/di/src/index.ts", import.meta.url).href;
    const variantsUrl = new URL("../../packages/variants/src/index.ts", import.meta.url).href;
    const transportUrl = new URL("../../packages/transport/src/index.ts", import.meta.url).href;
    const stdioServerUrl = new URL("../../packages/transport-stdio/src/server.ts", import.meta.url)
      .href;

    const childScript = `
      import { Scope } from ${JSON.stringify(diUrl)};
      import { ExtensibleVariants, variant } from ${JSON.stringify(variantsUrl)};
      import { RootServerTransport, ServerTransport, TransportMeta } from ${JSON.stringify(transportUrl)};
      import { StdioTransportServer } from ${JSON.stringify(stdioServerUrl)};

      class TestTag extends ExtensibleVariants {}
      variant("test:pr2:stdio-tag")(TestTag);
      const tagField = TransportMeta.defineField("test:pr2:tag", TestTag.schema());

      const scope = Scope.createRoot();
      scope.provide(ServerTransport, RootServerTransport);
      const server = scope.get(ServerTransport);
      scope.run(() => {
        server.useCall("echo-tag", (_body, _signal, _input, meta) => {
          const tag = meta.get(tagField);
          return JSON.stringify({ isTag: tag instanceof TestTag, label: tag?.label ?? null });
        });
        new StdioTransportServer({ serverTransport: server });
      });
    `;

    const client = new StdioTransportClient({
      command: process.execPath,
      args: ["--input-type=module", "-e", childScript],
    });
    try {
      const meta = new TransportMeta().set(
        tagField,
        TestTag.create({ label: "cross-process" } as never) as TestTag,
      );
      const reply = await client.call("echo-tag", { meta });
      expect(JSON.parse(String(reply))).toEqual({ isTag: true, label: "cross-process" });
    } finally {
      client.dispose();
    }
  });

  it("attaches contract route metadata, enforces server input.parse(), projects reactive StateSync plain values, and stops retrying on Forbidden stream errors", async () => {
    const viewerField = TransportMeta.defineField("test:pr2:viewer", z.string());

    const rpcContract = defineRpcContract("items", {
      add: rpc.call(z.object({ count: z.number().int().positive() }), z.number()),
      upload: rpc.call(z.void(), z.string(), { binaryInput: true }),
      download: rpc.call(z.string(), z.void(), { binaryOutput: true }),
    });
    expect("routes" in rpcContract).toBe(false);
    expect(rpcContract.endpoints.add.route).toBe("rpc:items.add");

    const streamContract = defineStreamContract("feed", {
      numbers: stream.channel(z.object({ limit: z.number().int().min(1) }), z.number()),
    });
    expect("routes" in streamContract).toBe(false);
    expect(streamContract.endpoints.numbers.route).toBe("stream:feed.numbers");

    const syncContract = defineStateSyncContract("projected", {
      banner: stateSync.value(z.string()),
      items: stateSync.array(z.object({ id: z.string(), owner: z.string(), title: z.string() })),
      writableItems: stateSync.array(z.object({ id: z.string(), title: z.string() }), {
        writable: true,
      }),
      scores: stateSync.record(z.number()),
    });
    expect("readRoutes" in syncContract).toBe(false);
    expect(syncContract.endpoints.banner.readRoute).toBe("stream:state-sync:projected.banner");
    expect(syncContract.endpoints.items.readRoute).toBe("stream:state-sync:projected.items");
    expect(syncContract.endpoints.writableItems.readRoute).toBe(
      "stream:state-sync:projected.writableItems",
    );
    expect(syncContract.endpoints.scores.readRoute).toBe("stream:state-sync:projected.scores");
    expect("writeRoute" in syncContract.endpoints.items).toBe(false);
    expect("writeRoute" in syncContract.endpoints.banner).toBe(false);
    expect(syncContract.endpoints.writableItems.writeRoute).toBe(
      "rpc:state-sync:projected.writableItems",
    );

    const forbiddenContract = defineStateSyncContract("forbidden-sync", {
      secret: stateSync.value(z.string()),
    });

    const serverScope = Scope.createRoot();
    const clientScope = Scope.createRoot();
    try {
      serverScope.provideAll([
        [ServerTransport, RootServerTransport],
        RpcServerService,
        StreamServerService,
        StateSyncServerService,
      ]);
      const rootServer = serverScope.get(ServerTransport);

      const allItems = shallowReactive([
        { id: "1", owner: "alice", title: "A1" },
        { id: "2", owner: "bob", title: "B1" },
      ]);
      const allScores = shallowReactive(
        new Map<string, number>([
          ["alice:1", 10],
          ["bob:1", 20],
        ]),
      );
      const writableHost = serverScope.run(
        () => new SyncedArrayHost<{ id: string; title: string }>([]),
      )!;
      let forbiddenAttempts = 0;

      serverScope.run(() => {
        serverScope.get(RpcServerService).useHandlers(rpcContract, {
          add: ({ count }, ctx) => (ctx.meta.get(viewerField) === "alice" ? count + 1 : count),
          upload: (_, ctx) => new Response(ctx.binaryInput).text(),
          download: (text) => new Response(text).body!,
        });
        serverScope.get(StreamServerService).useHandlers(streamContract, {
          async *numbers({ limit }) {
            for (let i = 1; i <= limit; i++) yield i;
          },
        });
        serverScope.get(StateSyncServerService).useHandlers(syncContract, {
          banner: (ctx) => `hello:${ctx.meta.get(viewerField) ?? "anon"}`,
          items: (ctx) => {
            const viewer = ctx.meta.get(viewerField);
            return allItems
              .filter((entry) => entry.owner === viewer)
              .map((entry) => ({ ...entry }));
          },
          writableItems: () => writableHost,
          scores: (ctx) => {
            const prefix = `${ctx.meta.get(viewerField) ?? ""}:`;
            const out: Record<string, number> = {};
            for (const [k, v] of allScores) {
              if (k.startsWith(prefix)) out[k] = v;
            }
            return out;
          },
        });
        rootServer.useStream(forbiddenContract.endpoints.secret.readRoute, async function* () {
          forbiddenAttempts += 1;
          throw new Error("Forbidden: denied by guard");
          yield "";
        });
      });

      await expect(
        dispatchServerCall(rootServer, rpcContract.endpoints.add.route, {
          body: JSON.stringify({ count: -5 }),
        }),
      ).rejects.toThrow();
      await expect(
        dispatchServerStream(rootServer, streamContract.endpoints.numbers.route, {
          body: JSON.stringify({ limit: 0 }),
        })
          [Symbol.asyncIterator]()
          .next(),
      ).rejects.toThrow();

      const liveMeta = new TransportMeta().set(viewerField, "alice");
      clientScope.provideAll([
        [TransportClient, createDescriptor(DirectTransportClient, rootServer, liveMeta)],
        RpcClientService,
        StateSyncClientService,
      ]);

      const rpcClient = clientScope.run(() => clientScope.get(RpcClientService).use(rpcContract))!;
      const signal = new AbortController().signal;
      const sum: number = await rpcClient.add({ count: 3 }, signal);
      expect(sum).toBe(4);
      const bytes: ReadableStream<Uint8Array> = await rpcClient.download("image", signal);
      const uploaded: string = await rpcClient.upload(undefined, bytes, signal);
      expect(uploaded).toBe("image");

      const syncClient = clientScope.run(() =>
        clientScope.get(StateSyncClientService).use(syncContract),
      )!;
      await expect
        .poll(() => syncClient.banner.synced && syncClient.items.synced && syncClient.scores.synced)
        .toBe(true);
      expect(syncClient.banner.value).toBe("hello:alice");
      expect(syncClient.items.items).toEqual([{ id: "1", owner: "alice", title: "A1" }]);
      expect([...syncClient.scores.items.entries()]).toEqual([["alice:1", 10]]);

      allItems.push({ id: "3", owner: "alice", title: "A2" });
      allScores.set("alice:2", 30);
      await expect.poll(() => syncClient.items.items.length).toBe(2);
      expect(syncClient.items.items.map((i) => i.id)).toEqual(["1", "3"]);
      await expect.poll(() => syncClient.scores.get("alice:2")).toBe(30);

      liveMeta.set(viewerField, "bob");
      await expect.poll(() => syncClient.banner.value).toBe("hello:bob");
      await expect.poll(() => syncClient.items.items.map((i) => i.id)).toEqual(["2"]);
      await expect.poll(() => [...syncClient.scores.items.entries()]).toEqual([["bob:1", 20]]);

      clientScope.run(() => clientScope.get(StateSyncClientService).use(forbiddenContract));
      await expect.poll(() => forbiddenAttempts).toBe(1);
      await new Promise((resolve) => setTimeout(resolve, 1_200));
      expect(forbiddenAttempts).toBe(1);
    } finally {
      clientScope.dispose();
      serverScope.dispose();
    }
  });

  it("supports HTTP-free createGatewayRouter + UiGatewayTransport, revokes active WS connections with 4403 when peer.authority becomes null, and hardens HttpAccessControlService navigation & bootstrap helpers", async () => {
    const harnessScope = Scope.createRoot();
    harnessScope.provideAll([[ServerTransport, RootServerTransport], RpcServerService]);
    const whoamiContract = defineRpcContract("whoami", {
      get: rpc.call(z.void(), z.string()),
    });
    harnessScope.run(() => {
      harnessScope.get(RpcServerService).useHandlers(whoamiContract, {
        get: (_input, ctx) =>
          ctx.meta.get(transportAuthorityField)?.principal instanceof OwnerAccessPrincipal
            ? "scoped-owner"
            : "missing",
      });
    });

    const registry = createHarnessRegistry();
    registry.register({
      meta: { harnessId: "h-local", name: "Local", kind: "local" },
      resolveRuntime: async () => harnessScope.get(ServerTransport),
    });
    registry.setDefault("h-local");

    const router = createGatewayRouter(registry);
    const peerAuthority = shallowRef<AccessAuthority | null>(
      AccessAuthority.full(OwnerAccessPrincipal.create()),
    );
    const peer: GatewayPeer = {
      surfaceId: "peer-1",
      authority: peerAuthority,
    };

    class DirectUiGatewayTransport extends UiGatewayTransport {
      override readonly connected = true;
      override forHarness(harnessId: string): TransportClient {
        return router.clientForPeer(peer, harnessId);
      }
    }

    const peerClientScope = Scope.createRoot();
    const httpServer = createHttpServer();
    const accessScope = Scope.createRoot();
    try {
      peerClientScope.provideAll([
        [TransportClient, createDescriptor(PeerTransportAdapter, router.clientForPeer(peer))],
        [UiGatewayTransport, DirectUiGatewayTransport],
        RpcClientService,
        StreamClientService,
        StateSyncClientService,
        UiGatewayService,
      ]);
      await peerClientScope.ready();

      const uiGateway = peerClientScope.get(UiGatewayService);
      await expect.poll(() => uiGateway.defaultHarnessId.value).toBe("h-local");
      const gwSync = peerClientScope.run(() =>
        peerClientScope.get(StateSyncClientService).use(GatewayStateSyncContract),
      )!;
      expect(gwSync.catalog.value?.defaultHarnessId).toBe("h-local");

      const hLocalScope = uiGateway.scope("h-local");
      const whoami = hLocalScope.run(() => hLocalScope.get(RpcClientService).use(whoamiContract))!;
      await expect(whoami.get()).resolves.toBe("scoped-owner");

      attachHttpGateway(httpServer, router, {
        authenticators: [{ authenticate: () => peer }],
      });
      await new Promise<void>((resolve) => httpServer.listen(0, "127.0.0.1", resolve));
      const port = (httpServer.address() as AddressInfo).port;

      const ws = new WebSocket(`ws://127.0.0.1:${port}/api/transport/ws`);
      await new Promise<void>((resolve, reject) => {
        ws.addEventListener("open", () => resolve(), { once: true });
        ws.addEventListener("error", () => reject(new Error("WebSocket failed")), { once: true });
      });
      const closedPromise = new Promise<number>((resolve) => {
        ws.addEventListener("close", (event) => resolve(event.code), { once: true });
      });
      peerAuthority.value = null;
      await expect(closedPromise).resolves.toBe(4403);
      await expect(whoami.get()).rejects.toThrow("Forbidden:");

      const loginHtml = formatLoginHtml(
        "<!doctype html><style>/* @harness/ui-auth/login.css */</style><title>Bootstrap Login</title>",
        "body{margin:0}",
      );
      expect(loginHtml).toContain("<style>body{margin:0}</style>");

      const origins = shallowRef<readonly string[]>([]);
      accessScope.provide(createDescriptor(SqliteService, { path: ":memory:" }));
      accessScope.provide(createDescriptor(AccessTokenService, "owner-fixed-secret-token"));
      accessScope.provide(
        createDescriptor(
          HttpAccessControlService,
          resolveHttpAccessOptions({ origins, password: "owner-password", loginHtml }),
        ),
      );
      const access = accessScope.get(HttpAccessControlService);
      await access.initialize();

      expect(access.isBootstrapDocumentPath("/")).toBe(true);
      expect(access.isBootstrapDocumentPath("/index.html")).toBe(true);
      expect(access.isBootstrapDocumentPath("/s/share_abc123")).toBe(true);
      expect(access.isBootstrapDocumentPath("/api/auth/status")).toBe(false);

      const providerDisposeScope = accessScope.createChild();
      providerDisposeScope.run(() => {
        access.useProvider({
          authenticate(req) {
            return req.headers.authorization === "Bearer htk_custom"
              ? { surfaceId: "token-peer", authority: AccessAuthority.none() }
              : null;
          },
        });
      });

      let callbackHits = 0;
      const admissionServer = createHttpServer(async (req, res) => {
        const pathname = new URL(req.url ?? "/", "http://localhost").pathname;
        if (
          await handleWebviewResourceRequest(pathname, req, res, access, async (_q, r) => {
            r.writeHead(200).end("resource");
          })
        ) {
          return;
        }
        if (
          await handleUriCallbackRequest(pathname, req, res, access, async (_q, r) => {
            callbackHits += 1;
            r.writeHead(200).end("oauth-ok");
          })
        ) {
          return;
        }
        if (await access.handleRequest(req, res)) return;
        res.writeHead(200).end(`ok:${pathname}`);
      });
      await new Promise<void>((resolve) => admissionServer.listen(0, "127.0.0.1", resolve));
      const admissionOrigin = `http://127.0.0.1:${(admissionServer.address() as AddressInfo).port}`;
      origins.value = [admissionOrigin];

      try {
        const shareDoc = await fetch(`${admissionOrigin}/s/share_abc123`);
        expect(shareDoc.status).toBe(200);
        expect(shareDoc.headers.get("cache-control")).toBe("no-store");
        expect(await shareDoc.text()).toContain("Bootstrap Login");

        const apiDoc = await rawGet(`${admissionOrigin}/api/private`, {
          "Sec-Fetch-Dest": "document",
        });
        expect(apiDoc.status).toBe(401);

        const authedByProvider = await fetch(`${admissionOrigin}/custom`, {
          headers: { Authorization: "Bearer htk_custom" },
        });
        expect(authedByProvider.status).toBe(200);
        providerDisposeScope.dispose();
        const afterDispose = await fetch(`${admissionOrigin}/custom`, {
          headers: { Authorization: "Bearer htk_custom" },
        });
        expect(afterDispose.status).toBe(401);

        const cbUrl = `${admissionOrigin}/api/vscode-uri-callback/${"a".repeat(32)}/ext.auth/did-auth?code=1`;
        expect((await fetch(cbUrl)).status).toBe(403);

        const loginRes = await fetch(`${admissionOrigin}/api/auth/login`, {
          method: "POST",
          headers: { Origin: admissionOrigin, "content-type": "application/json" },
          body: JSON.stringify({ password: "owner-password" }),
        });
        const ownerCookie = loginRes.headers.get("set-cookie")!.split(";")[0]!;

        expect(
          (
            await rawGet(cbUrl, {
              Cookie: ownerCookie,
              "Sec-Fetch-Mode": "no-cors",
              "Sec-Fetch-Dest": "image",
            })
          ).status,
        ).toBe(403);
        expect(callbackHits).toBe(0);

        const validNav = await rawGet(cbUrl, {
          Cookie: ownerCookie,
          "Sec-Fetch-Site": "cross-site",
          "Sec-Fetch-Mode": "navigate",
          "Sec-Fetch-Dest": "document",
        });
        expect(validNav.status).toBe(200);
        expect(validNav.body).toBe("oauth-ok");
        expect(callbackHits).toBe(1);
      } finally {
        await new Promise<void>((resolve) => admissionServer.close(() => resolve()));
      }
    } finally {
      peerClientScope.dispose();
      router.dispose();
      harnessScope.dispose();
      accessScope.dispose();
      if (httpServer.listening) {
        await new Promise<void>((resolve) => httpServer.close(() => resolve()));
      }
    }
  });
});
