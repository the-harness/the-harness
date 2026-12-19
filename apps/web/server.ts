import {
  createServer as createHttpServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import { readFile } from "node:fs/promises";
import { hostname } from "node:os";
import { isAbsolute, relative, resolve, sep } from "node:path";
import type { Duplex } from "node:stream";
import { fileURLToPath } from "node:url";
import { AccessTokenService } from "@harness/access-token";
import { createDescriptor, Scope } from "@harness/di";
import { attachGateway, createHarnessRegistry } from "@harness/gateway";
import { HarnessIdentityService } from "@harness/harness-identity";
import type { HarnessId } from "@harness/harness-identity/types";
import { HttpAccessControlService } from "@harness/http-access-control";
import { SqliteService } from "@harness/sqlite";
import type { RootServerTransport } from "@harness/transport";
import type { Ref } from "reactivity";
import { createServer as createViteServer, type InlineConfig, type ViteDevServer } from "vite-plus";
import { createServerModuleLoader, getLoadedServerModule } from "./server-modules.ts";
import {
  createServerOrigins,
  formatLoginHtml,
  handleLoginDocument,
  resolveWebAccessOptions,
} from "./src/server/access.ts";
import { handleUriCallbackRequest, handleWebviewResourceRequest } from "./src/server/api.ts";
import { resolveWebDatabaseOptions } from "./src/server/database.ts";
import type * as DevServer from "./src/server/dev.ts";
import { authorizeGatewayRequest, authorizeGatewayStream } from "./src/server/gateway-authorization.ts";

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
  let loginHtml: string;
  let webApi: WebApiHandle | undefined;
  let restarting: Promise<void> | undefined;
  try {
    scope.provide(createDescriptor(SqliteService, resolveWebDatabaseOptions()));
    database = scope.get(SqliteService);
    scope.provide(HarnessIdentityService);
    const identity = scope.get(HarnessIdentityService);
    scope.provide(createDescriptor(AccessTokenService, { token: process.env.HARNESS_TOKEN }));
    accessToken = scope.get(AccessTokenService);
    scope.provide(createDescriptor(HttpAccessControlService, resolveWebAccessOptions({
      password: process.env.HARNESS_PASSWORD,
      origins: createServerOrigins(httpServer, host),
    })));
    access = scope.get(HttpAccessControlService);
    await Promise.all([access.initialize(), scope.ready()]);
    const localHarnessId = identity.id;
    const [document, styles] = await Promise.all([
      readFile(new URL(import.meta.resolve("@harness/ui-auth/login.html")), "utf8"),
      readFile(new URL(import.meta.resolve("@harness/ui-auth/login.css")), "utf8"),
    ]);
    loginHtml = formatLoginHtml(document, styles);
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
              config.base !== "/" || config.appType !== "custom" ||
              config.server.middlewareMode !== true ||
              !ws || ws.server !== viteUpgrades || ws.path !== "/__hmr" ||
              ws.port !== undefined || ws.host !== undefined || ws.clientPort !== undefined ||
              config.server.https || Object.keys(config.server.proxy ?? {}).length
            ) {
              throw new Error("The Web server requires internal Vite middleware and a single authenticated HTTP/WS listener");
            }
          },
        },
      ],
    });
    webApi = attachWebApi(vite, internal, access, database, accessToken, localHarnessId);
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
      if (!(await access.authenticate(request))) {
        socket.end("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Length: 0\r\n\r\n", () => socket.destroy());
        return;
      }
      if (restarting) await restarting.catch(() => {});
      if (socket.destroyed) return;
      const path = new URL(request.url ?? "/", "http://localhost").pathname;
      const protocol = request.headers["sec-websocket-protocol"];
      if (path === "/__hmr" && (protocol === "vite-hmr" || protocol === "vite-ping")) {
        const ws = vite.config.server.ws;
        if (!ws || !ws.server?.emit("upgrade", request, socket, head)) socket.destroy();
      } else if (path === "/api/transport/ws") {
        transportSockets.add(socket);
        socket.once("close", () => transportSockets.delete(socket));
        internal.emit("upgrade", request, socket, head);
      } else {
        socket.end("HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Length: 0\r\n\r\n", () => socket.destroy());
      }
    })().catch(() => socket.destroy());
  });

  async function handleRequest(request: IncomingMessage, response: ServerResponse): Promise<void> {
    response.setHeader("cache-control", "no-store");
    const path = new URL(request.url ?? "/", "http://localhost").pathname;
    if (await access.handleLoginLink(request, response)) return;
    if (await handleWebviewResourceRequest(path, request, response, access, serveResource)) return;
    if (await handleUriCallbackRequest(path, request, response, access, serveCallback)) return;

    if (await handleLoginDocument(request, response, access, path, loginHtml)) return;
    if (await access.handleRequest(request, response)) return;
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
    const runtime = await getLoadedServerModule<typeof DevServer>(vite, "/src/server/dev.ts").catch(() => undefined);
    if (!runtime) {
      response.writeHead(404).end("Not Found");
      return;
    }
    await runtime.handleWebviewResource(request, response);
  }

  async function serveCallback(request: IncomingMessage, response: ServerResponse): Promise<void> {
    if (restarting) await restarting.catch(() => {});
    const runtime = await getLoadedServerModule<typeof DevServer>(vite, "/src/server/dev.ts").catch(() => undefined);
    if (!runtime) {
      response.writeHead(404).end("Not Found");
      return;
    }
    await runtime.handleUriCallback(request, response);
  }

  async function handleHtml(request: IncomingMessage, response: ServerResponse, path: string): Promise<void> {
    if (
      (request.method !== "GET" && request.method !== "HEAD") ||
      !(path === "/" || path.endsWith(".html") || request.headers.accept?.includes("text/html"))
    ) {
      response.writeHead(404).end("Not Found");
      return;
    }
    const file = resolve(vite.config.root, path.endsWith(".html") ? `.${decodeURIComponent(path)}` : "index.html");
    const child = relative(vite.config.root, file);
    if (isAbsolute(child) || child === ".." || child.startsWith(`..${sep}`)) {
      response.writeHead(403).end("Forbidden");
      return;
    }
    const html = await readFile(file, "utf8");
    const transformed = await vite.transformIndexHtml(path, html, request.url);
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" })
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
      return closing ??= (async () => {
        if (restarting) await restarting.catch(() => {});
        await webApi?.reset();
        for (const socket of sockets) socket.destroy();
        internal.emit("close");
        try {
          await Promise.all([
            vite.close(),
            new Promise<void>((resolveClosed, reject) => {
              if (!httpServer.listening) return resolveClosed();
              httpServer.close((error) => error ? reject(error) : resolveClosed());
            }),
          ]);
        } finally {
          try {
            await ownedDatabase.close();
          } finally {
            scope.dispose();
          }
        }
      })();
    },
  };
}

interface WebApiHandle {
  preload(): void;
  reset(): Promise<void>;
}

function attachWebApi(
  vite: ViteDevServer,
  httpServer: Server,
  access: HttpAccessControlService,
  database: SqliteService,
  accessToken: AccessTokenService,
  localHarnessId: HarnessId,
): WebApiHandle {
  const loadModule = createServerModuleLoader(vite);
  let inFlight: Promise<ReturnType<typeof DevServer.getServerScope>> | undefined;
  let generation = 0;
  const registry = createHarnessRegistry();
  let mountedSshScope: object | undefined;
  function loadScope() {
    if (inFlight) return inFlight;
    const currentGen = generation;
    const task = (async () => {
      const runtime = await loadModule<typeof DevServer>("/src/server/dev.ts");
      await database.flush();
      const scope = runtime.getServerScope(database, accessToken);
      await scope.ready();
      if (currentGen !== generation) {
        runtime.disposeServerScope();
        throw new Error("Server restarted while loading scope");
      }
      if (mountedSshScope !== scope) {
        mountedSshScope = scope;
        const [
          { SshHarnessesService },
          { useSshHarnesses, useSshHarnessRpcHandlers, useSshHarnessStreamHandlers },
          { resolveSshBoot },
          { createHostLlmBridgeTransport },
          { RemotePackageService },
        ] = await Promise.all([
          loadModule<typeof import("@harness/harness-ssh")>("@harness/harness-ssh"),
          loadModule<typeof import("@harness/harness-ssh/setups")>("@harness/harness-ssh/setups"),
          loadModule<typeof import("./src/server/ssh-boot.ts")>("/src/server/ssh-boot.ts"),
          loadModule<typeof import("@harness/remote-llm-bridge")>("@harness/remote-llm-bridge"),
          loadModule<typeof import("@harness/remote-package")>("@harness/remote-package"),
        ]);
        scope.provide(SshHarnessesService);
        scope.get(RemotePackageService).useHarnessResolver((harnessId) => registry.resolve(harnessId));
        scope.setup(() => {
          useSshHarnesses(registry, {
            resolveBoot: resolveSshBoot,
            createReverseTransport: createHostLlmBridgeTransport,
          });
          useSshHarnessStreamHandlers();
          useSshHarnessRpcHandlers();
        });
        await scope.ready();
      }
      return scope;
    })().finally(() => {
      if (inFlight === task) inFlight = undefined;
    });
    inFlight = task;
    return task;
  }

  registry.register({
    meta: { harnessId: localHarnessId, name: "Local", kind: "local", location: hostname() },
    async resolveRuntime() {
      const [scope, { ServerTransport }] = await Promise.all([
        loadScope(),
        loadModule<typeof import("@harness/transport")>("@harness/transport"),
      ]);
      return scope.get(ServerTransport) as RootServerTransport;
    },
  });
  registry.setDefault(localHarnessId);
  attachGateway(httpServer, registry, {
    authenticators: [access],
    authorizeRequest: authorizeGatewayRequest,
    authorizeStream: authorizeGatewayStream,
  });
  return {
    preload() {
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
      const runtime = await getLoadedServerModule<typeof DevServer>(vite, "/src/server/dev.ts").catch(
        () => undefined,
      );
      runtime?.disposeServerScope();
    },
  };
}
