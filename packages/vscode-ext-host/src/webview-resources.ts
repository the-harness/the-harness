import type { IncomingMessage, ServerResponse } from "node:http";
import { Uri } from "@harness/vscode-types";
import type { ExtensionHostService } from "./service.ts";

export async function serveWebviewResource(
  host: Pick<ExtensionHostService, "executeCommand">,
  request: IncomingMessage,
  response: ServerResponse,
): Promise<void> {
  try {
    if (request.method !== "GET") {
      response.writeHead(405).end();
      return;
    }
    const url = new URL(request.url ?? "/", "http://localhost");
    const fileMatch = /^\/([^/]+)\/([^/]+)\/file(\/.*)$/.exec(url.pathname);
    const remoteMatch = /^\/([^/]+)\/([^/]+)\/harness-fs\/([^/]+)(\/.*)$/.exec(url.pathname);
    if (!fileMatch && !remoteMatch) {
      response.writeHead(404).end();
      return;
    }
    const sessionId = decodeURIComponent((fileMatch ?? remoteMatch)![1]!);
    const resourceId = decodeURIComponent((fileMatch ?? remoteMatch)![2]!);
    const resourceUri = fileMatch
      ? Uri.file(decodeURIComponent(fileMatch[3]!))
      : Uri.from({
          scheme: "harness-fs",
          authority: decodeURIComponent(remoteMatch![3]!),
          path: decodeURIComponent(remoteMatch![4]!),
          query: url.search.slice(1),
        });
    const result = await host.executeCommand<{ body: string; mime: string }>(
      sessionId,
      `__webview.resource.${resourceId}`,
      resourceUri.toJSON(),
    );
    response.writeHead(200, {
      "content-type": result.mime,
      "access-control-allow-origin": "*",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
    });
    response.end(Buffer.from(result.body, "base64"));
  } catch {
    response.writeHead(404).end();
  }
}
