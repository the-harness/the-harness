import type { IncomingMessage, ServerResponse } from "node:http";
import type { AccessTokenService } from "@harness/access-token";
import type { SqliteService } from "@harness/sqlite";
import { ExtensionHostService, serveWebviewResource } from "@harness/vscode-ext-host";
import { createServerScope, getPluginWebEntry } from "./scope.ts";

let scope: ReturnType<typeof createServerScope> | undefined;

export function getServerScope(database: SqliteService, accessToken: AccessTokenService) {
  return scope ??= createServerScope({
    database,
    accessToken,
    deepSeekApiKey: process.env.DEEPSEEK_API_KEY,
    mockLlm: process.env.HARNESS_MOCK_LLM === "1",
  });
}

export function readPluginWebEntry(revision: string): string | undefined {
  return scope && getPluginWebEntry(scope, revision);
}

export function handleWebviewResource(request: IncomingMessage, response: ServerResponse): Promise<void> {
  if (!scope || scope.isDisposed) {
    response.writeHead(404).end("Not Found");
    return Promise.resolve();
  }
  return serveWebviewResource(scope.get(ExtensionHostService), request, response);
}

if (import.meta.hot) {
  import.meta.hot.accept();
  import.meta.hot.dispose(() => scope?.dispose());
  // A full reload re-evaluates the module graph without running dispose callbacks.
  import.meta.hot.on("vite:beforeFullReload", () => scope?.dispose());
}
