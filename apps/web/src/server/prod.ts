import { createServer } from "node:http";
import { release } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { BrowserProxyService, resolveBrowserHostOrigin, resolveHostFrameCsp } from "@harness/browser-proxy";
import { createDescriptor, Scope } from "@harness/di";
import { createHarnessRegistry } from "@harness/gateway";
import { attachHttpGateway, registerLocalHarness } from "@harness/gateway/web";
import { HarnessIdentityService } from "@harness/harness-identity";
import { serveStaticDist } from "@harness/http-access-control";
import { ShareService } from "@harness/share";
import { SqliteService } from "@harness/sqlite";
import { LaunchTelemetryPayload, TelemetryService } from "@harness/telemetry";
import { ServerTransport, type RootServerTransport } from "@harness/transport";
import { formatLoginHtml } from "@harness/ui-auth/login";
import loginDocument from "@harness/ui-auth/login.html?raw";
import loginStyles from "@harness/ui-auth/login.css?raw";
import {
  ExtensionHostService,
  serveUriCallback,
  serveWebviewResource,
} from "@harness/vscode-ext-host";
import {
  createWebGatewayRouter,
  handleWebGatewayHttpRequest,
  provideWebAccessControl,
} from "./gateway.ts";
import { resolveWebDatabasePath } from "./installed.ts";
import { createServerScope, resolveTelemetryCommit, setupServerGateway } from "./scope.ts";

const loginHtml = formatLoginHtml(loginDocument, loginStyles);

export interface StartWebServerOptions {
  readonly host?: string;
  readonly port?: number;
  readonly resetToken?: boolean;
  readonly dataDir?: string;
  readonly browserProxyCertsDir?: string;
  readonly password?: string;
  readonly installed?: boolean;
}

export async function startWebServer(options: StartWebServerOptions = {}): Promise<void> {
  const distDir = resolve(fileURLToPath(new URL("../client", import.meta.url)));
  const port = options.port ?? Number(process.env.PORT ?? 2233);
  const host = options.host ?? process.env.HOST ?? "0.0.0.0";
  const scope = createServerScope({
    dataDir: options.dataDir,
    browserProxyCertsDir: options.browserProxyCertsDir,
    extensionHostWorkerPath: fileURLToPath(new URL("./extension-host.mjs", import.meta.url)),
    browserHostOrigin: resolveBrowserHostOrigin(port, host),
  });
  await scope.ready();
  void scope.get(TelemetryService).report(
    LaunchTelemetryPayload.create({
      entry: options.installed ? "desktop" : "web",
      commit: resolveTelemetryCommit(),
      os: process.platform,
      osVersion: release(),
      arch: process.arch,
      locale: Intl.DateTimeFormat().resolvedOptions().locale || "unknown",
    }),
  );
  const hostFrameCsp = resolveHostFrameCsp(scope.get(BrowserProxyService));

  const registry = createHarnessRegistry();
  registerLocalHarness(
    registry,
    scope.get(HarnessIdentityService).id,
    async () => scope.get(ServerTransport) as RootServerTransport,
  );

  const server = createServer(async (req, res) => {
    const pathname = new URL(req.url ?? "/", "http://localhost").pathname;
    if (
      await handleWebGatewayHttpRequest(pathname, req, res, {
        access,
        serveWebviewResource: (request, response) =>
          serveWebviewResource(scope.get(ExtensionHostService), request, response),
        serveUriCallback: (request, response) =>
          serveUriCallback(scope.get(ExtensionHostService), request, response),
      })
    ) {
      return;
    }
    if (pathname === "/api" || pathname.startsWith("/api/")) {
      res.writeHead(404).end("Not Found");
      return;
    }
    await serveStaticDist(pathname, req, res, { distDir, csp: hostFrameCsp });
  });

  const gatewayScope = Scope.createRoot({ id: "web-gateway" });
  gatewayScope.provide(
    createDescriptor(SqliteService, { path: resolveWebDatabasePath(options.dataDir) }),
  );
  const { accessToken, access } = provideWebAccessControl(gatewayScope, server, host, loginHtml, {
    password: options.password,
  });
  await Promise.all([access.initialize(), gatewayScope.ready()]);
  if (options.resetToken) await accessToken.reset();

  const router = createWebGatewayRouter(gatewayScope, registry, server);
  await gatewayScope.ready();
  const shares = gatewayScope.get(ShareService);
  await setupServerGateway(scope, registry, shares);
  let closing = false;
  const shutdown = () => {
    if (closing) return;
    closing = true;
    server.close();
    server.closeIdleConnections?.();
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
  server.once("close", () => {
    process.off("SIGINT", shutdown);
    process.off("SIGTERM", shutdown);
    router.dispose();
    gatewayScope.dispose();
    scope.dispose();
  });
  attachHttpGateway(server, router, {
    authenticators: [access],
  });

  server.listen(port, host, () => {
    console.log(`Harness listening on ${access.loginUrl.value}`);
  });
}

if (import.meta.main) {
  const { values } = parseArgs({ options: { "reset-token": { type: "boolean", default: false } } });
  void startWebServer({ resetToken: values["reset-token"] });
}
