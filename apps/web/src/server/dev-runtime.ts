import type { IncomingMessage, Server, ServerResponse } from "node:http";
import type { Duplex } from "node:stream";
import { resolveHostFrameCsp } from "@harness/browser-proxy";
import type { Scope } from "@harness/di";
import { createHarnessRegistry } from "@harness/gateway";
import { attachHttpGateway, registerLocalHarness } from "@harness/gateway/web";
import type { HarnessId } from "@harness/harness-identity/types";
import type { HttpAccessControlService } from "@harness/http-access-control";
import { ShareService } from "@harness/share";
import { TransportClient, TransportMeta, type TransportCallOptions } from "@harness/transport";
import { serializeValue } from "@harness/variants";
import type { ViteDevServer } from "vite-plus";
import { createServerModuleLoader, getLoadedServerModule } from "../../server-modules.ts";
import type * as DevServer from "./dev.ts";
import { createWebGatewayRouter } from "./gateway.ts";

export interface DevRuntime {
  preload(): void;
  reset(): Promise<void>;
  peekBrowserFrameCsp(): string | undefined;
  handleTransportRequest(request: IncomingMessage, response: ServerResponse): boolean;
  handleTransportUpgrade(request: IncomingMessage, socket: Duplex, head: Buffer): boolean;
  closeConnections(): void;
  dispose(): void;
  serveWebviewResource(request: IncomingMessage, response: ServerResponse): Promise<void>;
  serveUriCallback(request: IncomingMessage, response: ServerResponse): Promise<void>;
}

export interface AttachDevRuntimeOptions {
  readonly vite: ViteDevServer;
  readonly httpServer?: Server;
  readonly access: HttpAccessControlService;
  readonly localHarnessId: HarnessId;
  readonly gatewayScope: Scope;
  readonly resolveBrowserHostOrigin: () => string | undefined;
  readonly waitForRestart: () => Promise<void>;
}

export function attachDevRuntime(options: AttachDevRuntimeOptions): DevRuntime {
  const {
    vite,
    httpServer,
    access,
    localHarnessId,
    gatewayScope,
    resolveBrowserHostOrigin,
    waitForRestart,
  } = options;
  const loadModule = createServerModuleLoader(vite);
  let inFlight: Promise<ReturnType<typeof DevServer.getServerScope>> | undefined;
  let generation = 0;
  let mountedSshScope: object | undefined;
  let browserFrameCsp: string | undefined;
  const registry = createHarnessRegistry();

  function loadScope() {
    if (inFlight) return inFlight;
    const currentGen = generation;
    const task = (async () => {
      const runtime = await loadModule<typeof DevServer>("/src/server/dev.ts");
      const scope = runtime.getServerScope(resolveBrowserHostOrigin(), localHarnessId);
      try {
        await scope.ready();
        if (currentGen !== generation || scope.isDisposed) {
          throw new Error("Server restarted while loading scope");
        }
        if (mountedSshScope !== scope) {
          mountedSshScope = scope;
          scope.onDispose(() => {
            if (mountedSshScope === scope) {
              mountedSshScope = undefined;
              browserFrameCsp = undefined;
            }
          });
          const { BrowserProxyService, setupServerGateway } = runtime;
          const proxy = scope.get(BrowserProxyService);
          if (proxy.port.value > 0 && proxy.getSessionNonce()) {
            browserFrameCsp = resolveHostFrameCsp(proxy);
          }
          await setupServerGateway(scope, registry, gatewayScope.get(ShareService));
          if (currentGen !== generation || scope.isDisposed) {
            throw new Error("Server restarted while loading scope");
          }
        }
        return scope;
      } catch (error) {
        try {
          scope.dispose();
        } catch {}
        throw error;
      }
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

  const router = createWebGatewayRouter(gatewayScope, registry, httpServer);
  const gateway = attachHttpGateway(null, router, {
    authenticators: [access],
  });

  async function serveLoadedRuntime(
    request: IncomingMessage,
    response: ServerResponse,
    handler: (
      runtime: typeof DevServer,
      req: IncomingMessage,
      res: ServerResponse,
    ) => Promise<void>,
  ): Promise<void> {
    await waitForRestart();
    // A capability request must never initialize or re-import the Agent runtime.
    const runtime = await getLoadedServerModule<typeof DevServer>(vite, "/src/server/dev.ts").catch(
      () => undefined,
    );
    if (!runtime) {
      response.writeHead(404).end("Not Found");
      return;
    }
    await handler(runtime, request, response);
  }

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
    handleTransportRequest(request, response) {
      return gateway.handleRequest(request, response);
    },
    handleTransportUpgrade(request, socket, head) {
      return gateway.handleUpgrade(request, socket, head);
    },
    closeConnections() {
      gateway.closeConnections();
    },
    dispose() {
      gateway.dispose();
      router.dispose();
    },
    serveWebviewResource(request, response) {
      return serveLoadedRuntime(request, response, (runtime, req, res) =>
        runtime.handleWebviewResource(req, res),
      );
    },
    serveUriCallback(request, response) {
      return serveLoadedRuntime(request, response, (runtime, req, res) =>
        runtime.handleUriCallback(req, res),
      );
    },
  };
}
