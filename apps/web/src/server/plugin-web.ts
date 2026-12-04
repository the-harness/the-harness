import type { IncomingMessage, ServerResponse } from "node:http";
import type { HttpAccessControlService } from "@harness/http-access-control";
import { pluginWebEntryPrefix } from "@harness/plugins/web-entry";

export function pluginWebEntryRevision(path: string): string | undefined {
  if (!path.startsWith(pluginWebEntryPrefix)) return;
  return /^([0-9a-f-]{36})\.js$/.exec(path.slice(pluginWebEntryPrefix.length))?.[1];
}

export async function servePluginWebEntry(
  request: IncomingMessage,
  response: ServerResponse,
  access: HttpAccessControlService,
  readEntry: (revision: string) => string | undefined | Promise<string | undefined>,
): Promise<boolean> {
  const { pathname } = new URL(request.url ?? "/", "http://localhost");
  if (!pathname.startsWith(pluginWebEntryPrefix)) return false;

  const peer = await access.authenticate(request);
  if (peer?.role !== "owner") {
    response.writeHead(peer ? 403 : 401).end();
    return true;
  }
  if (request.method !== "GET") {
    response.writeHead(405, { allow: "GET" }).end();
    return true;
  }

  const revision = pluginWebEntryRevision(pathname);
  const source = revision ? await readEntry(revision) : undefined;
  if (source === undefined) {
    response.writeHead(404).end("Not Found");
    return true;
  }
  response.writeHead(200, {
    "content-type": "text/javascript; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  }).end(source);
  return true;
}
