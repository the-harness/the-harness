import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { hostname } from "node:os";
import { extname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { AccessTokenService } from "@harness/access-token";
import { createDescriptor } from "@harness/di";
import { attachGateway, createHarnessRegistry } from "@harness/gateway";
import { HarnessIdentityService } from "@harness/harness-identity";
import { SshHarnessesService } from "@harness/harness-ssh";
import {
  useSshHarnesses,
  useSshHarnessRpcHandlers,
  useSshHarnessStreamHandlers,
} from "@harness/harness-ssh/setups";
import { createHostLlmBridgeTransport } from "@harness/remote-llm-bridge";
import { HttpAccessControlService } from "@harness/http-access-control";
import { RemotePackageService } from "@harness/remote-package";
import { ServerTransport, type RootServerTransport } from "@harness/transport";
import loginDocument from "@harness/ui-auth/login.html?raw";
import loginStyles from "@harness/ui-auth/login.css?raw";
import { ExtensionHostService, serveUriCallback, serveWebviewResource } from "@harness/vscode-ext-host";
import { createServerScope } from "./scope.ts";
import { resolveSshBoot } from "./ssh-boot.ts";
import { authorizeGatewayRequest, authorizeGatewayStream } from "./gateway-authorization.ts";
import {
  createServerOrigins,
  formatLoginHtml,
  handleLoginDocument,
  resolveWebAccessOptions,
} from "./access.ts";
import { handleUriCallbackRequest, handleWebviewResourceRequest } from "./api.ts";

const loginHtml = formatLoginHtml(loginDocument, loginStyles);

export interface StartWebServerOptions {
  readonly host?: string;
  readonly port?: number;
  readonly resetToken?: boolean;
}

export async function startWebServer(options: StartWebServerOptions = {}): Promise<void> {
  const distDir = resolve(fileURLToPath(new URL("../client", import.meta.url)));
  const port = options.port ?? Number(process.env.PORT ?? 2233);
  const host = options.host ?? process.env.HOST ?? "127.0.0.1";

  const MIME_TYPES: Record<string, string> = {
    ".html": "text/html; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".webp": "image/webp",
    ".ico": "image/x-icon",
    ".wasm": "application/wasm",
    ".woff2": "font/woff2",
    ".woff": "font/woff",
    ".ttf": "font/ttf",
  };

  const scope = createServerScope({
    deepSeekApiKey: process.env.DEEPSEEK_API_KEY,
    extensionHostWorkerPath: fileURLToPath(new URL("./extension-host.mjs", import.meta.url)),
  });
  await scope.ready();

  const registry = createHarnessRegistry();
  scope.get(RemotePackageService).useHarnessResolver((harnessId) => registry.resolve(harnessId));
  const localHarnessId = scope.get(HarnessIdentityService).id;
  registry.register({
    meta: {
      harnessId: localHarnessId,
      name: "Local",
      kind: "local",
      location: hostname(),
    },
    resolveRuntime: async () => scope.get(ServerTransport) as RootServerTransport,
  });
  registry.setDefault(localHarnessId);

  const server = createServer(async (req, res) => {
    res.setHeader("cache-control", "no-store");
    if (await access.handleLoginLink(req, res)) return;
    const url = new URL(req.url ?? "/", "http://localhost");
    if (
      await handleWebviewResourceRequest(url.pathname, req, res, access, (request, response) =>
        serveWebviewResource(scope.get(ExtensionHostService), request, response),
      )
    ) {
      return;
    }
    if (
      await handleUriCallbackRequest(url.pathname, req, res, access, (request, response) =>
        serveUriCallback(scope.get(ExtensionHostService), request, response),
      )
    ) {
      return;
    }
    if (await handleLoginDocument(req, res, access, url.pathname, loginHtml)) return;
    if (await access.handleRequest(req, res)) return;
    if (url.pathname === "/api" || url.pathname.startsWith("/api/")) {
      res.writeHead(404).end("Not Found");
      return;
    }
    const relPath = url.pathname === "/" ? "index.html" : url.pathname.replace(/^\/+/, "");
    const filePath = resolve(distDir, relPath);
    const child = relative(distDir, filePath);

    if (isAbsolute(child) || child === ".." || child.startsWith("..\\") || child.startsWith("../")) {
      res.statusCode = 403;
      res.end("Forbidden");
      return;
    }

    try {
      const content = await readFile(filePath);
      res.setHeader("content-type", MIME_TYPES[extname(filePath)] ?? "application/octet-stream");
      res.end(req.method === "HEAD" ? undefined : content);
    } catch {
      try {
        const indexHtml = await readFile(join(distDir, "index.html"));
        res.setHeader("content-type", "text/html; charset=utf-8");
        res.end(req.method === "HEAD" ? undefined : indexHtml);
      } catch {
        res.statusCode = 404;
        res.end("Not Found");
      }
    }
  });

  scope.provide(
    createDescriptor(
      HttpAccessControlService,
      resolveWebAccessOptions({
        password: process.env.HARNESS_PASSWORD,
        origins: createServerOrigins(server, host),
      }),
    ),
  );
  const access = scope.get(HttpAccessControlService);
  await access.initialize();
  if (options.resetToken) await scope.get(AccessTokenService).reset();

  scope.provide(SshHarnessesService);
  scope.setup(() => {
    useSshHarnesses(registry, {
      resolveBoot: resolveSshBoot,
      createReverseTransport: createHostLlmBridgeTransport,
    });
    useSshHarnessStreamHandlers();
    useSshHarnessRpcHandlers();
  });
  await scope.ready();

  attachGateway(server, registry, {
    authenticators: [access],
    authorizeRequest: authorizeGatewayRequest,
    authorizeStream: authorizeGatewayStream,
  });

  server.listen(port, host, () => {
    console.log(`Harness listening on ${access.loginUrl.value}`);
  });
}

if (import.meta.main) {
  const { values } = parseArgs({ options: { "reset-token": { type: "boolean", default: false } } });
  void startWebServer({ resetToken: values["reset-token"] });
}
