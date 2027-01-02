import { readFile } from "node:fs/promises";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { AccessPolicyService } from "@harness/access";
import { AccessTokenService } from "@harness/access-token";
import {
  useAccessTokensRpcHandlers,
  useAccessTokensStateSyncHandlers,
} from "@harness/access-token/setups";
import { createDescriptor, inject, optionalInject, type Scope } from "@harness/di";
import "@harness/fs/access";
import { createGatewayRouter, type GatewayRouter, type HarnessRegistry } from "@harness/gateway";
import "@harness/gateway/access";
import {
  createServerOrigins,
  HttpAccessControlService,
  resolveHttpAccessOptions,
} from "@harness/http-access-control";
import "@harness/llm/access";
import { RpcServerService } from "@harness/rpc";
import "@harness/session-digest/access";
import "@harness/session-manager/access";
import { ShareService } from "@harness/share";
import { createShareHttpProvider } from "@harness/share/http";
import { useShareRpcHandlers, useShareStateSyncHandlers } from "@harness/share/setups";
import { useShareHostStateSyncHandlers } from "@harness/share-host/setups";
import { StateSyncServerService } from "@harness/state-sync";
import { RootServerTransport, ServerTransport } from "@harness/transport";
import { formatLoginHtml } from "@harness/ui-auth/login";
import { handleUriCallbackRequest, handleWebviewResourceRequest } from "@harness/vscode-ext-host";
import "@harness/workspace-catalog/access";

export async function loadLoginHtml(): Promise<string> {
  const [document, styles] = await Promise.all([
    readFile(new URL(import.meta.resolve("@harness/ui-auth/login.html")), "utf8"),
    readFile(new URL(import.meta.resolve("@harness/ui-auth/login.css")), "utf8"),
  ]);
  return formatLoginHtml(document, styles);
}

export function createWebGatewayRouter(
  scope: Scope,
  registry: HarnessRegistry,
  httpServer?: Server,
): GatewayRouter {
  scope.provideAll([
    [ServerTransport, RootServerTransport],
    RpcServerService,
    StateSyncServerService,
    AccessPolicyService,
    ShareService,
  ]);
  scope.setup(() => {
    useAccessTokensStateSyncHandlers();
    useAccessTokensRpcHandlers();
    useShareStateSyncHandlers();
    useShareRpcHandlers();
    if (httpServer) useShareHostStateSyncHandlers(httpServer);
    const httpAccess = optionalInject(HttpAccessControlService);
    if (httpAccess) {
      httpAccess.useProvider(createShareHttpProvider(inject(ShareService), httpAccess.sessions));
    }
  });
  return createGatewayRouter(registry, {
    gatewayTransport: scope.get(ServerTransport) as RootServerTransport,
    policy: scope.get(AccessPolicyService),
  });
}

export function provideWebAccessControl(
  scope: Scope,
  httpServer: Server,
  host: string,
  loginHtml: string,
  options: { readonly password?: string } = {},
): { readonly accessToken: AccessTokenService; readonly access: HttpAccessControlService } {
  scope.provide(createDescriptor(AccessTokenService, process.env.HARNESS_TOKEN));
  scope.provide(
    createDescriptor(
      HttpAccessControlService,
      resolveHttpAccessOptions({
        password: options.password ?? process.env.HARNESS_PASSWORD,
        origins: createServerOrigins(httpServer, host),
        loginHtml,
      }),
    ),
  );
  return {
    accessToken: scope.get(AccessTokenService),
    access: scope.get(HttpAccessControlService),
  };
}

export async function handleWebGatewayHttpRequest(
  pathname: string,
  request: IncomingMessage,
  response: ServerResponse,
  options: {
    readonly access: HttpAccessControlService;
    readonly serveWebviewResource: (req: IncomingMessage, res: ServerResponse) => Promise<void>;
    readonly serveUriCallback: (req: IncomingMessage, res: ServerResponse) => Promise<void>;
  },
): Promise<boolean> {
  if (
    await handleWebviewResourceRequest(
      pathname,
      request,
      response,
      options.access,
      options.serveWebviewResource,
    )
  ) {
    return true;
  }
  if (
    await handleUriCallbackRequest(
      pathname,
      request,
      response,
      options.access,
      options.serveUriCallback,
    )
  ) {
    return true;
  }
  return await options.access.handleRequest(request, response);
}
