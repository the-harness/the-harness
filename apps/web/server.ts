import {
  createServer as createHttpServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import type { Duplex } from "node:stream";
import { fileURLToPath } from "node:url";
import { AccessPolicyService } from "@harness/access";
import type { AccessTokenService } from "@harness/access-token";
import { resolveBrowserHostOrigin, resolveHostFrameCsp } from "@harness/browser-proxy";
import { createDescriptor, Scope } from "@harness/di";
import { HarnessIdentityService } from "@harness/harness-identity";
import type { HttpAccessControlService } from "@harness/http-access-control";
import { SqliteService } from "@harness/sqlite";
import { toValue, type Ref } from "reactivity";
import type { InlineConfig, ViteDevServer } from "vite-plus";
import { resolveWebDatabasePath } from "./src/server/installed.ts";
import { attachDevRuntime, type DevRuntime } from "./src/server/dev-runtime.ts";
import {
  handleWebGatewayHttpRequest,
  loadLoginHtml,
  provideWebAccessControl,
} from "./src/server/gateway.ts";
import { createWebViteServer, type WebViteServer } from "./src/server/vite-dev.ts";

export interface WebServer {
  readonly accessToken: AccessTokenService;
  readonly loginUrl: Readonly<Ref<string | undefined>>;
  readonly httpServer: Server;
  readonly vite: ViteDevServer;
  listen(): Promise<void>;
  close(): Promise<void>;
}

export async function createWebServer(options: InlineConfig = {}): Promise<WebServer> {
  const scope = Scope.createRoot({ id: "web-access" });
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
  const host = options.server?.host === true ? "0.0.0.0" : options.server?.host || "0.0.0.0";
  let access: HttpAccessControlService;
  let accessToken: AccessTokenService;
  let policy: AccessPolicyService;
  let viteServer: WebViteServer;
  let devRuntime: DevRuntime | undefined;
  let closing: Promise<void> | undefined;
  let preloadTimer: ReturnType<typeof setTimeout> | undefined;

  function schedulePreload(): void {
    if (closing || preloadTimer) return;
    preloadTimer = setTimeout(() => {
      preloadTimer = undefined;
      if (!closing) devRuntime?.preload();
    }, 2_000);
    preloadTimer.unref();
  }

  try {
    const loginHtml = await loadLoginHtml();
    scope.provide(createDescriptor(SqliteService, { path: resolveWebDatabasePath() }));
    scope.provide(HarnessIdentityService);
    const identity = scope.get(HarnessIdentityService);
    ({ accessToken, access } = provideWebAccessControl(scope, httpServer, host, loginHtml));
    await Promise.all([access.initialize(), scope.ready()]);

    viteServer = await createWebViteServer({
      viteOptions: options,
      root: fileURLToPath(new URL("./", import.meta.url)),
      configFile: fileURLToPath(new URL("./vite.config.ts", import.meta.url)),
      host,
      async onBeforeRestart() {
        await devRuntime?.reset();
        devRuntime?.closeConnections();
      },
      onAfterRestart() {
        if (!closing) schedulePreload();
      },
    });
    devRuntime = attachDevRuntime({
      vite: viteServer.vite,
      httpServer,
      access,
      localHarnessId: identity.id,
      gatewayScope: scope,
      resolveBrowserHostOrigin: () => resolveBrowserHostOrigin(httpServer, host),
      waitForRestart: () => viteServer.waitForRestart(),
    });
    await scope.ready();
    policy = scope.get(AccessPolicyService);
  } catch (error) {
    devRuntime?.dispose();
    scope.dispose();
    throw error;
  }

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
      await viteServer.waitForRestart();
      if (socket.destroyed) return;
      const pathname = new URL(request.url ?? "/", "http://localhost").pathname;
      if (
        viteServer.handleHmrUpgrade(
          request,
          socket,
          head,
          pathname,
          policy.hasFullAccess(toValue(peer.authority)),
        )
      ) {
        return;
      }
      if (devRuntime?.handleTransportUpgrade(request, socket, head)) return;
      socket.end("HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Length: 0\r\n\r\n", () =>
        socket.destroy(),
      );
    })().catch(() => socket.destroy());
  });

  async function handleRequest(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const pathname = new URL(request.url ?? "/", "http://localhost").pathname;
    if (
      await handleWebGatewayHttpRequest(pathname, request, response, {
        access,
        serveWebviewResource: (req, res) => devRuntime!.serveWebviewResource(req, res),
        serveUriCallback: (req, res) => devRuntime!.serveUriCallback(req, res),
      })
    ) {
      return;
    }
    await viteServer.waitForRestart();
    if (response.destroyed) return;
    if (devRuntime?.handleTransportRequest(request, response)) return;
    if (pathname === "/api" || pathname.startsWith("/api/")) {
      response.writeHead(404).end("Not Found");
      return;
    }
    viteServer.vite.middlewares(request, response, () => {
      void viteServer
        .handleHtml(request, response, pathname, access.isBootstrapDocumentPath(pathname), async (req) => {
          const peer = await access.authenticate(req);
          const fullAccess = policy.hasFullAccess(peer ? toValue(peer.authority) : null);
          const cachedFrameCsp = devRuntime?.peekBrowserFrameCsp();
          return {
            fullAccess,
            frameCsp: cachedFrameCsp ?? resolveHostFrameCsp(),
          };
        })
        .catch(() => {
          if (response.headersSent) response.destroy();
          else response.writeHead(500).end("Unable to load page");
        });
    });
  }

  return {
    accessToken,
    loginUrl: access.loginUrl,
    httpServer,
    vite: viteServer.vite,
    async listen() {
      await new Promise<void>((resolveListening, reject) => {
        httpServer.once("error", reject);
        httpServer.listen(viteServer.vite.config.server.port, host, () => {
          httpServer.off("error", reject);
          if (!closing) schedulePreload();
          resolveListening();
        });
      });
    },
    close() {
      if (preloadTimer) {
        clearTimeout(preloadTimer);
        preloadTimer = undefined;
      }
      return (closing ??= (async () => {
        await viteServer.waitForRestart();
        await devRuntime?.reset();
        for (const socket of sockets) socket.destroy();
        devRuntime?.dispose();
        try {
          await Promise.all([
            viteServer.vite.close(),
            new Promise<void>((resolveClosed, reject) => {
              if (!httpServer.listening) return resolveClosed();
              httpServer.close((error) => (error ? reject(error) : resolveClosed()));
            }),
          ]);
        } finally {
          scope.dispose();
        }
      })());
    },
  };
}
