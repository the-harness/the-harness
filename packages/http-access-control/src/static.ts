import { readFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { extname, isAbsolute, join, relative, resolve } from "node:path";

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".wasm": "application/wasm",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".ttf": "font/ttf",
};

export interface ServeStaticDistOptions {
  readonly distDir: string;
  readonly csp?: string;
}

export async function serveStaticDist(
  pathname: string,
  request: IncomingMessage,
  response: ServerResponse,
  options: ServeStaticDistOptions,
): Promise<void> {
  const relPath = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
  const filePath = resolve(options.distDir, relPath);
  const child = relative(options.distDir, filePath);

  if (
    isAbsolute(child) ||
    child === ".." ||
    child.startsWith("..\\") ||
    child.startsWith("../")
  ) {
    response.statusCode = 403;
    response.end("Forbidden");
    return;
  }

  try {
    const content = await readFile(filePath);
    const ext = extname(filePath);
    response.setHeader("content-type", MIME_TYPES[ext] ?? "application/octet-stream");
    if (ext === ".html" && options.csp) response.setHeader("content-security-policy", options.csp);
    response.end(request.method === "HEAD" ? undefined : content);
  } catch {
    const accept = request.headers.accept;
    const canFallbackToSpa =
      (request.method === "GET" || request.method === "HEAD") &&
      extname(filePath) === "" &&
      (!accept || accept.includes("text/html") || accept.includes("*/*"));
    if (!canFallbackToSpa) {
      response.statusCode = 404;
      response.end("Not Found");
      return;
    }
    try {
      const indexHtml = await readFile(join(options.distDir, "index.html"));
      response.setHeader("content-type", "text/html; charset=utf-8");
      if (options.csp) response.setHeader("content-security-policy", options.csp);
      response.end(request.method === "HEAD" ? undefined : indexHtml);
    } catch {
      response.statusCode = 404;
      response.end("Not Found");
    }
  }
}
