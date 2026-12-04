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
import { createDescriptor, createRootScope } from "@harness/di";
import { attachGateway, createHarnessRegistry } from "@harness/gateway";
import { HttpAccessControlService } from "@harness/http-access-control";
import { SqliteService } from "@harness/sqlite";
import type { RootServerTransport } from "@harness/transport";
import { pluginWebEntryPrefix } from "@harness/plugins/web-entry";
import type { Ref } from "reactivity";
import { createServer as createViteServer, type InlineConfig, type ViteDevServer } from "vite-plus";
import { createServerModuleLoader, getLoadedServerModule } from "./server-modules.ts";
import {
  createServerOrigins,
  formatLoginHtml,
  handleLoginDocument,
  resolveWebAccessOptions,
} from "./src/server/access.ts";
import { handleWebviewResourceRequest } from "./src/server/api.ts";
import { resolveWebDatabaseOptions } from "./src/server/database.ts";
import type * as DevServer from "./src/server/dev.ts";
import { authorizeGatewayRequest, authorizeGatewayStream } from "./src/server/gateway-authorization.ts";
import { pluginWebEntryRevision, servePluginWebEntry } from "./src/server/plugin-web.ts";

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
  const scope = createRootScope({ id: "web-access" });
  // Never listen on this server. Business handlers only receive admitted HTTP/WS requests.
  const internal = createHttpServer();
  const sockets = new Set<Duplex>();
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
  let preloadScope: (() => void) | undefined;
  try {
    scope.provide(createDescriptor(SqliteService, resolveWebDatabaseOptions()));
    database = scope.get(SqliteService);
    scope.provide(createDescriptor(AccessTokenService, { token: process.env.HARNESS_TOKEN }));
    accessToken = scope.get(AccessTokenService);
    scope.provide(createDescriptor(HttpAccessControlService, resolveWebAccessOptions({
      password: process.env.HARNESS_PASSWORD,
      origins: createServerOrigins(httpServer, host),
    })));
    access = scope.get(HttpAccessControlService);
    await access.initialize();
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
          name: "harness:web-plugin-entry",
          enforce: "pre",
          applyToEnvironment: (environment) => environment.name === "client",
          resolveId(id) {
            if (pluginWebEntryRevision(id)) return `\0${id}`;
          },
          load(id) {
            if (!id.startsWith("\0")) return;
            const revision = pluginWebEntryRevision(id.slice(1));
            if (revision) return readPluginWebEntry(revision);
          },
        },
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
    const preload = attachWebApi(vite, internal, access, database, accessToken);
    preloadScope = preload;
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
  httpServer.on("upgrade", (request, socket, head) => {
    void (async () => {
      if (!(await access.authenticate(request))) {
        socket.end("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Length: 0\r\n\r\n", () => socket.destroy());
        return;
      }
      const path = new URL(request.url ?? "/", "http://localhost").pathname;
      const protocol = request.headers["sec-websocket-protocol"];
      if (path === "/__hmr" && (protocol === "vite-hmr" || protocol === "vite-ping")) {
        const ws = vite.config.server.ws;
        if (!ws || !ws.server?.emit("upgrade", request, socket, head)) socket.destroy();
      } else if (path === "/api/transport/ws") {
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

    if (await handleLoginDocument(request, response, access, path, loginHtml)) return;
    if (await access.handleRequest(request, response)) return;
    if (path === "/api" || path.startsWith("/api/")) {
      if (
        await servePluginWebEntry(request, response, access, async (revision) => {
          if (await readPluginWebEntry(revision) === undefined) return;
          return (await vite.transformRequest(path))?.code;
        })
      ) {
        return;
      }
      response.writeHead(404).end("Not Found");
      return;
    }
    // Requests for Vite's virtual IDs must still go through the plugin route.
    if (decodeURIComponent(path).includes(pluginWebEntryPrefix)) {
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

  async function readPluginWebEntry(revision: string): Promise<string | undefined> {
    const runtime = await getLoadedServerModule<typeof DevServer>(vite, "/src/server/dev.ts");
    return runtime?.readPluginWebEntry(revision);
  }

  async function serveResource(request: IncomingMessage, response: ServerResponse): Promise<void> {
    // A capability request must never initialize or re-import the Agent runtime.
    const runtime = await getLoadedServerModule<typeof DevServer>(vite, "/src/server/dev.ts").catch(() => undefined);
    if (!runtime) {
      response.writeHead(404).end("Not Found");
      return;
    }
    await runtime.handleWebviewResource(request, response);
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

  let closing: Promise<void> | undefined;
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
          if (!closing) preloadScope?.();
          resolveListening();
        });
      });
    },
    close() {
      return closing ??= (async () => {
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

function attachWebApi(
  vite: ViteDevServer,
  httpServer: Server,
  access: HttpAccessControlService,
  database: SqliteService,
  accessToken: AccessTokenService,
): () => void {
  const loadModule = createServerModuleLoader(vite);
  let inFlight: Promise<ReturnType<typeof DevServer.getServerScope>> | undefined;
  const registry = createHarnessRegistry();
  let mountedSshScope: object | undefined;
  function loadScope() {
    return inFlight ??= (async () => {
      const runtime = await loadModule<typeof DevServer>("/src/server/dev.ts");
      await database.flush();
      const scope = runtime.getServerScope(database, accessToken);
      if (mountedSshScope !== scope) {
        mountedSshScope = scope;
        const [
          { useSshHarnesses },
          { resolveSshBoot },
          { createHostLlmBridgeTransport },
        ] = await Promise.all([
          loadModule<typeof import("@harness/harness-ssh")>("@harness/harness-ssh"),
          loadModule<typeof import("./src/server/ssh-boot.ts")>("/src/server/ssh-boot.ts"),
          loadModule<typeof import("@harness/remote-llm-bridge")>("@harness/remote-llm-bridge"),
        ]);
        scope.run(() =>
          useSshHarnesses(registry, {
            resolveBoot: resolveSshBoot,
            createReverseTransport: createHostLlmBridgeTransport,
          }),
        );
      }
      return scope;
    })().finally(() => {
      inFlight = undefined;
    });
  }

  registry.register({
    meta: { harnessId: "local-default", name: "Local", kind: "local", location: hostname() },
    async resolveRuntime() {
      const [scope, { ServerTransport }] = await Promise.all([
        loadScope(),
        loadModule<typeof import("@harness/transport")>("@harness/transport"),
      ]);
      return scope.get(ServerTransport) as RootServerTransport;
    },
  });
  attachGateway(httpServer, registry, {
    authenticators: [access],
    authorizeRequest: authorizeGatewayRequest,
    authorizeStream: authorizeGatewayStream,
  });
  return () => {
    void Promise.all([
      loadScope(),
      loadModule<typeof import("@harness/transport")>("@harness/transport"),
    ]).catch((error) => {
      console.error("Failed to preload server scope:", error);
    });
  };
}
