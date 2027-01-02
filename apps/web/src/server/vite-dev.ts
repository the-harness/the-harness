import { readFile } from "node:fs/promises";
import { createServer as createHttpServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { isAbsolute, relative, resolve, sep } from "node:path";
import type { Duplex } from "node:stream";
import { createServer as createViteServer, type InlineConfig, type ViteDevServer } from "vite-plus";

export interface WebViteServerOptions {
  readonly viteOptions: InlineConfig;
  readonly root: string;
  readonly configFile: string;
  readonly host: string;
  readonly onBeforeRestart: () => Promise<void>;
  readonly onAfterRestart: () => void;
}

export interface DevHtmlContext {
  readonly fullAccess: boolean;
  readonly frameCsp: string;
}

export interface WebViteServer {
  readonly vite: ViteDevServer;
  waitForRestart(): Promise<void>;
  handleHmrUpgrade(
    request: IncomingMessage,
    socket: Duplex,
    head: Buffer,
    pathname: string,
    fullAccess: boolean,
  ): boolean;
  handleHtml(
    request: IncomingMessage,
    response: ServerResponse,
    path: string,
    isBootstrapPath: boolean,
    resolveContext: (request: IncomingMessage) => Promise<DevHtmlContext>,
  ): Promise<void>;
}

export async function createWebViteServer(options: WebViteServerOptions): Promise<WebViteServer> {
  const { viteOptions, root, configFile, host, onBeforeRestart, onAfterRestart } = options;
  let viteUpgrades: Server;
  const vite = await createViteServer({
    ...viteOptions,
    root: viteOptions.root ?? root,
    configFile: viteOptions.configFile ?? configFile,
    appType: "custom",
    server: {
      ...viteOptions.server,
      host,
      middlewareMode: true,
    },
    plugins: [
      ...(viteOptions.plugins ?? []),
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

  let restarting: Promise<void> | undefined;

  function wrapViteRestart(): void {
    const rawRestart = vite.restart.bind(vite);
    vite.restart = (forceOptimize?: boolean) => {
      if (restarting) return restarting;
      const task = (async () => {
        // Dispose the previous SSR server scope and close transport sockets so clients
        // reconnect cleanly to the restarted runtime once Vite finishes rebuilding.
        await onBeforeRestart();
        try {
          await rawRestart(forceOptimize);
        } finally {
          wrapViteRestart();
        }
        onAfterRestart();
      })();
      restarting = task;
      void task.finally(() => {
        if (restarting === task) restarting = undefined;
      });
      return task;
    };
  }
  wrapViteRestart();

  async function waitForRestart(): Promise<void> {
    if (restarting) await restarting.catch(() => {});
  }

  return {
    vite,
    waitForRestart,
    handleHmrUpgrade(request, socket, head, pathname, fullAccess) {
      const protocol = request.headers["sec-websocket-protocol"];
      if (pathname !== "/__hmr" || (protocol !== "vite-hmr" && protocol !== "vite-ping")) {
        return false;
      }
      if (!fullAccess) {
        socket.end(
          "HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n",
          () => socket.destroy(),
        );
        return true;
      }
      const ws = vite.config.server.ws;
      if (!ws || !ws.server?.emit("upgrade", request, socket, head)) socket.destroy();
      return true;
    },
    async handleHtml(request, response, path, isBootstrapPath, resolveContext) {
      if (
        (request.method !== "GET" && request.method !== "HEAD") ||
        !(isBootstrapPath || request.headers.accept?.includes("text/html"))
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
      const { fullAccess, frameCsp } = await resolveContext(request);
      let transformed = await vite.transformIndexHtml(path, html, request.url);
      if (!fullAccess) {
        transformed = transformed.replace(
          /<script type="module" src="\/@vite\/client"><\/script>\s*/g,
          "",
        );
      }
      response
        .writeHead(200, {
          "content-type": "text/html; charset=utf-8",
          "content-security-policy": frameCsp,
        })
        .end(request.method === "HEAD" ? undefined : transformed);
    },
  };
}
