import type { IncomingMessage, ServerResponse } from "node:http";
import { Uri } from "@harness/vscode-types";
import type { ExtensionHostService } from "./service.ts";

function renderCallbackPage(title: string, message: string, autoClose: boolean): string {
  const closeScript = autoClose
    ? "<script>try{window.close()}catch{}</script>"
    : "";
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${title}</title>
<style>
  body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; display: flex; align-items: center; justify-content: center; min-height: 100vh; margin: 0; background: #1e1e1e; color: #cccccc; }
  main { max-width: 420px; padding: 32px; border-radius: 8px; background: #252526; border: 1px solid #3c3c3c; text-align: center; }
  h1 { font-size: 18px; margin: 0 0 12px; color: #ffffff; }
  p { font-size: 13px; line-height: 1.5; margin: 0; color: #b0b0b0; }
</style>
</head>
<body>
<main>
  <h1>${title}</h1>
  <p>${message}</p>
</main>
${closeScript}
</body>
</html>`;
}

export async function serveUriCallback(
  host: Pick<ExtensionHostService, "executeCommand">,
  request: IncomingMessage,
  response: ServerResponse,
): Promise<void> {
  const headers = {
    "content-type": "text/html; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
  };
  try {
    if (request.method !== "GET") {
      response.writeHead(405).end();
      return;
    }
    const url = new URL(request.url ?? "/", "http://localhost");
    const match = /^\/([^/]+)\/([^/]+)(\/.*)?$/.exec(url.pathname);
    if (!match) {
      response.writeHead(404, headers).end(
        renderCallbackPage("Invalid Callback", "The callback URL could not be parsed.", false),
      );
      return;
    }
    const sessionId = decodeURIComponent(match[1]!);
    const authority = decodeURIComponent(match[2]!);
    const uriPath = match[3] ? decodeURIComponent(match[3]) : "/";
    const query = url.search.startsWith("?") ? url.search.slice(1) : "";
    const target = Uri.from({ scheme: "harness", authority, path: uriPath, query });

    const handled = await host.executeCommand<boolean>(sessionId, "__uri.dispatch", target.toJSON());
    if (handled) {
      response.writeHead(200, headers).end(
        renderCallbackPage(
          "Authorization Complete",
          "You can close this tab and return to Harness.",
          true,
        ),
      );
      return;
    }
    response.writeHead(404, headers).end(
      renderCallbackPage(
        "Callback Not Handled",
        "No active extension handler accepted this callback. Return to Harness and try again.",
        false,
      ),
    );
  } catch {
    response.writeHead(404, headers).end(
      renderCallbackPage(
        "Session Unavailable",
        "The Harness session for this callback is no longer active. Return to Harness and try again.",
        false,
      ),
    );
  }
}
