import type { IncomingMessage, Server as HttpServer, ServerResponse } from "node:http";
import { networkInterfaces } from "node:os";
import type { HttpAccessControlOptions, HttpAccessControlService } from "@harness/http-access-control";
import { computed, shallowRef, type Ref } from "reactivity";

const LOGIN_CSP =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'";

export function formatLoginHtml(document: string, styles: string): string {
  return document.replace("/* @harness/ui-auth/login.css */", () => styles);
}

export async function handleLoginDocument(
  request: IncomingMessage,
  response: ServerResponse,
  access: HttpAccessControlService,
  path: string,
  loginHtml: string,
): Promise<boolean> {
  const isDocument =
    (request.method === "GET" || request.method === "HEAD") &&
    (path === "/" || path.endsWith(".html") || request.headers["sec-fetch-dest"] === "document");
  if (!isDocument || !access.isHostAllowed(request) || (await access.authenticate(request))) {
    return false;
  }
  response
    .writeHead(200, {
      "content-type": "text/html; charset=utf-8",
      "x-content-type-options": "nosniff",
      "content-security-policy": LOGIN_CSP,
    })
    .end(request.method === "HEAD" ? undefined : loginHtml);
  return true;
}

export interface WebAccessOptions {
  readonly origins: Readonly<Ref<readonly string[]>>;
  readonly password?: string;
}

export function resolveWebAccessOptions(options: WebAccessOptions): HttpAccessControlOptions {
  const publicOrigin = process.env.HARNESS_ORIGIN;
  if (publicOrigin) {
    const url = new URL(publicOrigin);
    if (
      !/^https?:$/.test(url.protocol) ||
      url.username || url.password || url.search || url.hash || url.pathname !== "/"
    ) {
      throw new Error("HARNESS_ORIGIN must be an HTTP(S) origin without a path or credentials");
    }
  }

  return {
    origins: computed(() => [...(publicOrigin ? [publicOrigin] : []), ...options.origins.value]),
    password: options.password,
  };
}

export function createServerOrigins(
  server: HttpServer | null,
  host?: string,
  protocol: "http:" | "https:" = "http:",
): Readonly<Ref<readonly string[]>> {
  const origins = shallowRef<readonly string[]>([]);
  const update = () => {
    const address = server?.address();
    if (!address || typeof address === "string") {
      origins.value = [];
      return;
    }
    const primary = host && host !== "0.0.0.0" && host !== "::" ? host
      : address.address !== "0.0.0.0" && address.address !== "::" ? address.address : "127.0.0.1";
    const hosts = new Set([primary, "localhost", "127.0.0.1", "::1"]);
    if (address.address === "0.0.0.0" || address.address === "::") {
      for (const entry of Object.values(networkInterfaces()).flat()) {
        if (entry?.family === "IPv4") hosts.add(entry.address);
      }
    } else {
      hosts.add(address.address);
    }
    origins.value = [...hosts].map((name) => {
      const hostname = name.includes(":") && !name.startsWith("[") ? `[${name}]` : name;
      return new URL(`${protocol}//${hostname}:${address.port}`).origin;
    });
  };
  server?.on("listening", update);
  server?.on("close", () => {
    origins.value = [];
  });
  update();
  return computed(() => origins.value);
}
