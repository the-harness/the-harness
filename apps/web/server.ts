import {
  createServer as createHttpServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import { readFile } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import type { Duplex } from "node:stream";
import { fileURLToPath } from "node:url";
import { AccessPolicyService, AllAccessCapabilities } from "@harness/access";
import type { AccessTokenService } from "@harness/access-token";
import { resolveHostFrameCsp } from "@harness/browser-proxy";
import { createDescriptor, Scope } from "@harness/di";
import { createHarnessRegistry, type GatewayPeer } from "@harness/gateway";
import { attachHttpGateway, registerLocalHarness } from "@harness/gateway/web";
import { HarnessIdentityService } from "@harness/harness-identity";
import type { HarnessId } from "@harness/harness-identity/types";
import type { HttpAccessControlService } from "@harness/http-access-control";
import { ShareService } from "@harness/share";
import { SqliteService } from "@harness/sqlite";
import { useSqliteAutoFlush } from "@harness/sqlite/setups";
import { TransportClient, TransportMeta, type TransportCallOptions } from "@harness/transport";
import { formatLoginHtml } from "@harness/ui-auth/login";
import { serializeValue } from "@harness/variants";
import { toValue, type Ref } from "reactivity";
import { createServer as createViteServer, type InlineConfig, type ViteDevServer } from "vite-plus";
import { createServerModuleLoader, getLoadedServerModule } from "./server-modules.ts";
import { resolveWebDatabaseOptions } from "./src/server/database.ts";
import type * as DevServer from "./src/server/dev.ts";
import {
  createWebGatewayRouter,
  handleWebGatewayHttpRequest,
  provideWebAccessControl,
} from "./src/server/gateway.ts";

const devPolicy = new AccessPolicyService();

function hasFullAccess(peer: GatewayPeer): boolean {
  const authority = toValue(peer.authority);
  return authority !== null && devPolicy.can(authority, AllAccessCapabilities.create());
}

export interface WebServer {
  readonly accessToken: AccessTokenService;
  readonly loginUrl: Readonly<Ref<string | undefined>>;
  readonly database: SqliteService;
  readonly httpServer: Server;
  readonly vite: ViteDevServer;
  listen(): Promise<void>;
  close(): Promise<void>;
}

export async function createWebServer(options: InlineConfig = {}): Promise<WebServer> {
  const scope = Scope.createRoot({ id: "web-access" });
  // Never listen on this server. Business handlers only receive admitted HTTP/WS requests.
  const internal = createHttpServer();
  const sockets = new Set<Duplex>();
  const transportSockets = new Set<Duplex>();
  const httpServer = createHttpServer((request, response) => {
    void handleRequest(request, response).catch(() => {
      if (response.headersSent) response.destroy();
      else response.writeHead(503).end("Service unavailable");
    });
  });
  httpServer.on("connection", (socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
  });
  const host = options.server?.host === true ? "0.0.0.0" : options.server?.host || "127.0.0.1";
  let database: SqliteService | undefined;
  let access: HttpAccessControlService;
  let accessToken: AccessTokenService;
  let vite: ViteDevServer;
  let webApi: WebApiHandle | undefined;
  let restarting: Promise<void> | undefined;
  try {
    const [document, styles] = await Promise.all([
      readFile(new URL(import.meta.resolve("@harness/ui-auth/login.html")), "utf8"),
      readFile(new URL(import.meta.resolve("@harness/ui-auth/login.css")), "utf8"),
    ]);
    const loginHtml = formatLoginHtml(document, styles);
    scope.provide(createDescriptor(SqliteService, resolveWebDatabaseOptions()));
    database = scope.get(SqliteService);
    scope.setup(() => {
      useSqliteAutoFlush();
    });
    scope.provide(HarnessIdentityService);
    const identity = scope.get(HarnessIdentityService);
    ({ accessToken, access } = provideWebAccessControl(scope, httpServer, host, loginHtml));
    await Promise.all([access.initialize(), scope.ready()]);
    const localHarnessId = identity.id;
    let viteUpgrades: Server;
    vite = await createViteServer({
      ...options,
      root: options.root ?? fileURLToPath(new URL("./", import.meta.url)),
      configFile: options.configFile ?? fileURLToPath(new URL("./vite.config.ts", import.meta.url)),
      appType: "custom",
      server: {
        ...options.server,
        host,
        middlewareMode: true,
      },
      plugins: [
        ...(options.plugins ?? []),
        {
          name: "harness:check-web-boundary",
          enforce: "post",
          config() {
            // Vite constructs the next server before closing the old one during restart.
            viteUpgrades = createHttpServer();
            return { server: { ws: { server: viteUpgrades, path: "/__hmr" } } };
          },
          configResolved(config) {
            const ws = config.server.ws;
            if (
              config.base !== "/" ||
              config.appType !== "custom" ||
              config.server.middlewareMode !== true ||
              !ws ||
              ws.server !== viteUpgrades ||
              ws.path !== "/__hmr" ||
              ws.port !== undefined ||
              ws.host !== undefined ||
              ws.clientPort !== undefined ||
              config.server.https ||
              Object.keys(config.server.proxy ?? {}).length
            ) {
              throw new Error(
                "The Web server requires internal Vite middleware and a single authenticated HTTP/WS listener",
              );
            }
          },
        },
      ],
    });
    webApi = attachWebApi(vite, internal, access, database, localHarnessId, scope);
    await scope.ready();
  } catch (error) {
    internal.emit("close");
    try {
      await database?.close();
    } finally {
      scope.dispose();
    }
    throw error;
  }

  const ownedDatabase = database;
  let closing: Promise<void> | undefined;

  function wrapViteRestart(): void {
    const rawRestart = vite.restart.bind(vite);
    vite.restart = (forceOptimize?: boolean) => {
      if (restarting) return restarting;
      const task = (async () => {
        // Dispose the previous SSR server scope and close transport sockets so clients
        // reconnect cleanly to the restarted runtime once Vite finishes rebuilding.
        await webApi?.reset();
        for (const socket of transportSockets) socket.destroy();
        try {
          await rawRestart(forceOptimize);
        } finally {
          wrapViteRestart();
        }
        if (!closing) webApi?.preload();
      })();
      restarting = task;
      void task.finally(() => {
        if (restarting === task) restarting = undefined;
      });
      return task;
    };
  }
  wrapViteRestart();

  httpServer.on("upgrade", (request, socket, head) => {
    void (async () => {
      const peer = await access.authenticate(request);
      if (!peer) {
        socket.end(
          "HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Length: 0\r\n\r\n",
          () => socket.destroy(),
        );
        return;
      }
      if (restarting) await restarting.catch(() => {});
      if (socket.destroyed) return;
      const path = new URL(request.url ?? "/", "http://localhost").pathname;
      const protocol = request.headers["sec-websocket-protocol"];
      if (path === "/__hmr" && (protocol === "vite-hmr" || protocol === "vite-ping")) {
        if (!hasFullAccess(peer)) {
          socket.end(
            "HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n",
            () => socket.destroy(),
          );
          return;
        }
        const ws = vite.config.server.ws;
        if (!ws || !ws.server?.emit("upgrade", request, socket, head)) socket.destroy();
      } else if (path === "/api/transport/ws") {
        transportSockets.add(socket);
        socket.once("close", () => transportSockets.delete(socket));
        internal.emit("upgrade", request, socket, head);
      } else {
        socket.end("HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Length: 0\r\n\r\n", () =>
          socket.destroy(),
        );
      }
    })().catch(() => socket.destroy());
  });

  async function handleRequest(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const path = new URL(request.url ?? "/", "http://localhost").pathname;
    if (
      await handleWebGatewayHttpRequest(path, request, response, {
        access,
        serveWebviewResource: serveResource,
        serveUriCallback: serveCallback,
      })
    ) {
      return;
    }
    if (restarting) await restarting.catch(() => {});
    if (response.destroyed) return;
    if (path.startsWith("/api/transport/")) {
      internal.emit("request", request, response);
      return;
    }
    if (path === "/api" || path.startsWith("/api/")) {
      response.writeHead(404).end("Not Found");
      return;
    }
    vite.middlewares(request, response, () => {
      void handleHtml(request, response, path).catch(() => {
        if (response.headersSent) response.destroy();
        else response.writeHead(500).end("Unable to load page");
      });
    });
  }

  async function serveResource(request: IncomingMessage, response: ServerResponse): Promise<void> {
    if (restarting) await restarting.catch(() => {});
    // A capability request must never initialize or re-import the Agent runtime.
    const runtime = await getLoadedServerModule<typeof DevServer>(vite, "/src/server/dev.ts").catch(
      () => undefined,
    );
    if (!runtime) {
      response.writeHead(404).end("Not Found");
      return;
    }
    await runtime.handleWebviewResource(request, response);
  }

  async function serveCallback(request: IncomingMessage, response: ServerResponse): Promise<void> {
    if (restarting) await restarting.catch(() => {});
    const runtime = await getLoadedServerModule<typeof DevServer>(vite, "/src/server/dev.ts").catch(
      () => undefined,
    );
    if (!runtime) {
      response.writeHead(404).end("Not Found");
      return;
    }
    await runtime.handleUriCallback(request, response);
  }

  async function handleHtml(
    request: IncomingMessage,
    response: ServerResponse,
    path: string,
  ): Promise<void> {
    if (
      (request.method !== "GET" && request.method !== "HEAD") ||
      !(access.isBootstrapDocumentPath(path) || request.headers.accept?.includes("text/html"))
    ) {
      response.writeHead(404).end("Not Found");
      return;
    }
    const file = resolve(
      vite.config.root,
      path.endsWith(".html") ? `.${decodeURIComponent(path)}` : "index.html",
    );
    const child = relative(vite.config.root, file);
    if (isAbsolute(child) || child === ".." || child.startsWith(`..${sep}`)) {
      response.writeHead(403).end("Forbidden");
      return;
    }
    const html = await readFile(file, "utf8");
    const peer = await access.authenticate(request);
    let transformed = await vite.transformIndexHtml(path, html, request.url);
    if (!peer || !hasFullAccess(peer)) {
      transformed = transformed.replace(
        /<script type="module" src="\/@vite\/client"><\/script>\s*/g,
        "",
      );
    }
    const cachedFrameCsp = webApi?.peekBrowserFrameCsp();
    if (!cachedFrameCsp && peer && hasFullAccess(peer)) webApi?.preload();
    const frameCsp = cachedFrameCsp ?? resolveHostFrameCsp();
    response
      .writeHead(200, {
        "content-type": "text/html; charset=utf-8",
        "content-security-policy": frameCsp,
      })
      .end(request.method === "HEAD" ? undefined : transformed);
  }

  return {
    accessToken,
    loginUrl: access.loginUrl,
    database,
    httpServer,
    vite,
    async listen() {
      await new Promise<void>((resolveListening, reject) => {
        httpServer.once("error", reject);
        httpServer.listen(vite.config.server.port, host, () => {
          httpServer.off("error", reject);
          if (!closing) webApi?.preload();
          resolveListening();
        });
      });
    },
    close() {
      return (closing ??= (async () => {
        if (restarting) await restarting.catch(() => {});
        await webApi?.reset();
        for (const socket of sockets) socket.destroy();
        internal.emit("close");
        try {
          await Promise.all([
            vite.close(),
            new Promise<void>((resolveClosed, reject) => {
              if (!httpServer.listening) return resolveClosed();
              httpServer.close((error) => (error ? reject(error) : resolveClosed()));
            }),
          ]);
        } finally {
          try {
            await ownedDatabase.close();
          } finally {
            scope.dispose();
          }
        }
      })());
    },
  };
}

interface WebApiHandle {
  preload(): void;
  reset(): Promise<void>;
  peekBrowserFrameCsp(): string | undefined;
}

function attachWebApi(
  vite: ViteDevServer,
  httpServer: Server,
  access: HttpAccessControlService,
  database: SqliteService,
  localHarnessId: HarnessId,
  gatewayScope: Scope,
): WebApiHandle {
  const loadModule = createServerModuleLoader(vite);
  let inFlight: Promise<ReturnType<typeof DevServer.getServerScope>> | undefined;
  let generation = 0;
  const registry = createHarnessRegistry();
  let mountedSshScope: object | undefined;
  let browserFrameCsp: string | undefined;
  function loadScope() {
    if (inFlight) return inFlight;
    const currentGen = generation;
    const task = (async () => {
      const runtime = await loadModule<typeof DevServer>("/src/server/dev.ts");
      await database.flush();
      const scope = runtime.getServerScope(database);
      await scope.ready();
      if (currentGen !== generation) {
        runtime.disposeServerScope();
        throw new Error("Server restarted while loading scope");
      }
      if (mountedSshScope !== scope) {
        mountedSshScope = scope;
        scope.onDispose(() => {
          if (mountedSshScope === scope) browserFrameCsp = undefined;
        });
        const { BrowserProxyService, setupServerGateway } = runtime;
        const proxy = scope.get(BrowserProxyService);
        if (proxy.port.value > 0 && proxy.getSessionNonce()) {
          browserFrameCsp = resolveHostFrameCsp(proxy);
        }
        await setupServerGateway(scope, registry, gatewayScope.get(ShareService));
      }
      return scope;
    })().finally(() => {
      if (inFlight === task) inFlight = undefined;
    });
    inFlight = task;
    return task;
  }

  registerLocalHarness(registry, localHarnessId, async () => {
    const [scope, runtime] = await Promise.all([
      loadScope(),
      loadModule<typeof DevServer>("/src/server/dev.ts"),
    ]);
    const ssrServer = scope.get(runtime.ServerTransport);
    const toSsrMeta = (meta: TransportMeta | undefined) =>
      meta
        ? runtime.TransportMeta.deserialize(
            TransportMeta.serialize(meta, serializeValue),
            runtime.deserializeValue,
          )
        : undefined;
    return new (class extends TransportClient {
      override call(route: string, callOptions?: TransportCallOptions) {
        return runtime.dispatchServerCall(ssrServer, route, {
          ...callOptions,
          meta: toSsrMeta(callOptions?.meta),
        });
      }
      override stream(route: string, callOptions?: TransportCallOptions) {
        return runtime.dispatchServerStream(ssrServer, route, {
          ...callOptions,
          meta: toSsrMeta(callOptions?.meta),
        });
      }
    })();
  });
  const router = createWebGatewayRouter(gatewayScope, registry);
  httpServer.once("close", () => router.dispose());
  attachHttpGateway(httpServer, router, {
    authenticators: [access],
  });
  return {
    preload() {
      if (inFlight) return;
      const currentGen = generation;
      void registry.resolve(localHarnessId).catch((error) => {
        if (currentGen === generation) {
          console.error("Failed to preload server scope:", error);
        }
      });
    },
    async reset() {
      generation += 1;
      inFlight = undefined;
      mountedSshScope = undefined;
      browserFrameCsp = undefined;
      const runtime = await getLoadedServerModule<typeof DevServer>(
        vite,
        "/src/server/dev.ts",
      ).catch(() => undefined);
      runtime?.disposeServerScope();
    },
    peekBrowserFrameCsp() {
      return browserFrameCsp;
    },
  };
}
