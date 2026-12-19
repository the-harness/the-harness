import type { IncomingMessage, ServerResponse } from "node:http";
import type { HttpAccessControlService } from "@harness/http-access-control";

export async function handleWebviewResourceRequest(
  path: string,
  request: IncomingMessage,
  response: ServerResponse,
  access: HttpAccessControlService,
  serveResource: (request: IncomingMessage, response: ServerResponse) => Promise<void>,
): Promise<boolean> {
  const prefix = "/api/vscode-webview-resource/";
  if (!path.startsWith(prefix)) return false;

  response.setHeader("cache-control", "no-store");
  if (!access.isHostAllowed(request)) {
    response.writeHead(403).end("Forbidden");
    return true;
  }
  if (request.method !== "GET") {
    response.writeHead(405).end();
    return true;
  }
  const resource = path.slice(prefix.length - 1);
  if (!/^\/[a-f0-9]{32}\/[a-f0-9-]{36}\/file\//.test(resource)) {
    response.writeHead(404).end("Not Found");
    return true;
  }

  request.url = resource;
  await serveResource(request, response);
  return true;
}

export async function handleUriCallbackRequest(
  path: string,
  request: IncomingMessage,
  response: ServerResponse,
  access: HttpAccessControlService,
  serveCallback: (request: IncomingMessage, response: ServerResponse) => Promise<void>,
): Promise<boolean> {
  const prefix = "/api/vscode-uri-callback/";
  if (!path.startsWith(prefix)) return false;

  response.setHeader("cache-control", "no-store");
  if (!access.isHostAllowed(request)) {
    response.writeHead(403).end("Forbidden");
    return true;
  }
  if (request.method !== "GET") {
    response.writeHead(405).end();
    return true;
  }
  const url = new URL(request.url ?? "/", "http://localhost");
  const suffix = url.pathname.slice(prefix.length - 1);
  if (!/^\/[a-f0-9]{32}\/[^/]+/.test(suffix)) {
    response.writeHead(404).end("Not Found");
    return true;
  }

  request.url = `${suffix}${url.search}`;
  await serveCallback(request, response);
  return true;
}

