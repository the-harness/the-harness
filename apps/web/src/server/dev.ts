import type { IncomingMessage, ServerResponse } from "node:http";
import type { SqliteService } from "@harness/sqlite";
export { BrowserProxyService } from "@harness/browser-proxy";
export {
  dispatchServerCall,
  dispatchServerStream,
  ServerTransport,
  TransportMeta,
} from "@harness/transport";
export { deserializeValue } from "@harness/variants";
import {
  ExtensionHostService,
  serveUriCallback,
  serveWebviewResource,
} from "@harness/vscode-ext-host";
import { createServerScope } from "./scope.ts";
export { setupServerGateway } from "./scope.ts";

let scope: ReturnType<typeof createServerScope> | undefined;

export function getServerScope(database: SqliteService) {
  return (scope ??= createServerScope({
    database,
    deepSeekApiKey: process.env.DEEPSEEK_API_KEY,
    mockLlm: process.env.HARNESS_MOCK_LLM === "1",
  }));
}

export function disposeServerScope(): void {
  scope?.dispose();
  scope = undefined;
}

export function handleWebviewResource(
  request: IncomingMessage,
  response: ServerResponse,
): Promise<void> {
  if (!scope || scope.isDisposed) {
    response.writeHead(404).end("Not Found");
    return Promise.resolve();
  }
  return serveWebviewResource(scope.get(ExtensionHostService), request, response);
}

export function handleUriCallback(
  request: IncomingMessage,
  response: ServerResponse,
): Promise<void> {
  if (!scope || scope.isDisposed) {
    response.writeHead(404).end("Not Found");
    return Promise.resolve();
  }
  return serveUriCallback(scope.get(ExtensionHostService), request, response);
}

if (import.meta.hot) {
  import.meta.hot.accept();
  import.meta.hot.dispose(disposeServerScope);
  // A full reload re-evaluates the module graph without running dispose callbacks.
  import.meta.hot.on("vite:beforeFullReload", disposeServerScope);
}
