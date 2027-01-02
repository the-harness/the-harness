import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, Server as HttpServer, ServerResponse } from "node:http";
import { networkInterfaces } from "node:os";
import { AccessAuthority, OwnerAccessPrincipal } from "@harness/access";
import { AccessTokenService } from "@harness/access-token";
import { inject, InstantiationService, OrderedList } from "@harness/di";
import type { GatewayPeer } from "@harness/gateway";
import type { GatewayHttpAuthenticator } from "@harness/gateway/web";
import { HttpSessionService } from "@harness/http-session";
import { computed, getCurrentScope, shallowRef, type ComputedRef, type Ref } from "reactivity";

const LOGIN_CSP =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'";

const PUBLIC_PWA_PATHS = new Set([
  "/manifest.webmanifest",
  "/favicon.svg",
  "/icons/icon-192.png",
  "/icons/icon-512.png",
]);

export interface HttpAccessControlOptions {
  readonly origins: Readonly<Ref<readonly string[]>>;
  readonly shareOnlyOrigins?: Readonly<Ref<readonly string[]>>;
  readonly password?: string;
  readonly loginHtml?: string;
}

export function resolveHttpAccessOptions(
  options: HttpAccessControlOptions,
): HttpAccessControlOptions {
  const publicOrigin = process.env.HARNESS_ORIGIN;
  if (publicOrigin) {
    const url = new URL(publicOrigin);
    if (
      !/^https?:$/.test(url.protocol) ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      url.pathname !== "/"
    ) {
      throw new Error("HARNESS_ORIGIN must be an HTTP(S) origin without a path or credentials");
    }
  }

  return {
    origins: computed(() => [...(publicOrigin ? [publicOrigin] : []), ...options.origins.value]),
    ...(options.shareOnlyOrigins ? { shareOnlyOrigins: options.shareOnlyOrigins } : {}),
    password: options.password,
    loginHtml: options.loginHtml,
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
    const primary =
      host && host !== "0.0.0.0" && host !== "::"
        ? host
        : address.address !== "0.0.0.0" && address.address !== "::"
          ? address.address
          : "127.0.0.1";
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

// Extensible interface: external HTTP/WS credential verifiers and auth routes plugged into HttpAccessControlService.
export interface HttpAccessProvider {
  authenticate(
    request: IncomingMessage,
    origin: URL | undefined,
  ): Promise<GatewayPeer | null> | GatewayPeer | null;
  handleRequest?(
    request: IncomingMessage,
    response: ServerResponse,
    origin: URL | undefined,
  ): Promise<boolean>;
}

export class HttpAccessControlService implements GatewayHttpAuthenticator {
  readonly loginUrl: Readonly<Ref<string | undefined>>;
  readonly sessions: HttpSessionService;
  private readonly accessToken = inject(AccessTokenService);
  private readonly credential: ComputedRef<string>;
  private readonly password: ComputedRef<string>;
  private readonly allowedOrigins: ComputedRef<URL[]>;
  private readonly shareOnlyOrigins: ComputedRef<URL[]>;
  private readonly loginHtml?: string;
  private readonly providers = new OrderedList<HttpAccessProvider>();

  constructor(options: HttpAccessControlOptions) {
    this.loginHtml = options.loginHtml;
    this.password = computed(() => options.password || this.accessToken.token);
    this.credential = computed(() =>
      JSON.stringify([
        options.password ?? null,
        this.accessToken.token,
        this.accessToken.configuredToken !== undefined,
      ]),
    );
    this.sessions = inject(InstantiationService).createInstance(HttpSessionService, {
      credential: this.credential,
    });
    this.allowedOrigins = computed(() => options.origins.value.map((origin) => new URL(origin)));
    this.shareOnlyOrigins = computed(() =>
      (options.shareOnlyOrigins?.value ?? []).map((origin) => new URL(origin)),
    );
    this.loginUrl = computed(() => {
      const origin = this.allowedOrigins.value[0];
      if (!origin) return undefined;
      const url = new URL(origin.origin);
      url.searchParams.set("token", this.accessToken.token);
      return url.href;
    });
  }

  async initialize(): Promise<void> {
    await this.accessToken.initialize();
    await this.sessions.initialize();
  }

  useProvider(provider: HttpAccessProvider): void {
    if (!getCurrentScope()?.active) {
      throw new Error("HttpAccessControlService.useProvider() requires an active EffectScope");
    }
    this.providers.add(provider);
  }

  isHostAllowed(request: IncomingMessage): boolean {
    return this.requestOrigin(request) !== undefined;
  }

  private isShareOnlyOrigin(request: IncomingMessage): boolean {
    return (
      !this.allowedOrigins.value.some((origin) => origin.host === request.headers.host) &&
      this.shareOnlyOrigins.value.some((origin) => origin.host === request.headers.host)
    );
  }

  isBootstrapDocumentPath(pathname: string): boolean {
    return pathname === "/" || pathname.endsWith(".html") || /^\/s\/[^/]+\/?$/.test(pathname);
  }

  private isTrustworthyOrigin(origin: URL): boolean {
    return (
      origin.protocol === "https:" ||
      origin.hostname === "localhost" ||
      origin.hostname === "127.0.0.1" ||
      origin.hostname === "[::1]"
    );
  }

  private hasSameOriginReferer(request: IncomingMessage, origin: URL): boolean {
    const referer = request.headers.referer;
    if (!referer) return true;
    try {
      return new URL(referer).origin === origin.origin;
    } catch {
      return false;
    }
  }

  private isSourceAllowed(request: IncomingMessage): boolean {
    const site = request.headers["sec-fetch-site"];
    const requestOrigin = this.requestOrigin(request);
    if (
      !requestOrigin ||
      (site !== undefined && site !== "same-origin" && site !== "none")
    ) {
      return false;
    }
    const origin = request.headers.origin;
    if (origin !== undefined) return requestOrigin.origin === origin;
    const bearer = Boolean(request.headers.authorization?.startsWith("Bearer "));
    // Cookie-bearing script/image requests may omit Origin. Require browser provenance or Bearer.
    return (
      bearer ||
      (!request.headers.upgrade &&
        (request.method === "GET" || request.method === "HEAD") &&
        (!request.headers.cookie ||
          site === "same-origin" ||
          site === "none" ||
          (site === undefined &&
            !this.isTrustworthyOrigin(requestOrigin) &&
            this.hasSameOriginReferer(request, requestOrigin))))
    );
  }

  async authenticate(request: IncomingMessage): Promise<GatewayPeer | null> {
    if (!this.isSourceAllowed(request)) return null;
    try {
      await this.initialize();
      const url = new URL(request.url ?? "/", "http://localhost");
      const origin = this.requestOrigin(request);
      if (url.searchParams.has("share") || /^\/s\/[^/]+\/?$/.test(url.pathname)) {
        for (const provider of this.providers.values) {
          const peer = await provider.authenticate(request, origin);
          if (peer) return peer;
        }
        return null;
      }
      const shareOnly = this.isShareOnlyOrigin(request);
      const authorization = request.headers.authorization;
      if (authorization !== undefined) {
        if (!authorization.startsWith("Bearer ")) return null;
        if (!shareOnly) {
          const raw = authorization.slice(7).trim();
          const authority = this.accessToken.verify(raw);
          if (authority) {
            return {
              surfaceId: raw.startsWith("htk_") ? `access-token:${raw.slice(4, 16)}` : randomUUID(),
              authority,
            };
          }
        }
        for (const provider of this.providers.values) {
          const peer = await provider.authenticate(request, origin);
          if (peer) return peer;
        }
        return null;
      }
      if (!shareOnly) {
        const sessionPeer = await this.authenticateSession(request);
        if (sessionPeer) return sessionPeer;
      }
      for (const provider of this.providers.values) {
        const peer = await provider.authenticate(request, origin);
        if (peer) return peer;
      }
      return null;
    } catch {
      return null;
    }
  }

  async authenticateNavigation(request: IncomingMessage): Promise<GatewayPeer | null> {
    if (this.isShareOnlyOrigin(request)) return null;
    const origin = this.requestOrigin(request);
    const mode = request.headers["sec-fetch-mode"];
    const destination = request.headers["sec-fetch-dest"];
    if (
      !origin ||
      request.method !== "GET" ||
      request.headers.upgrade ||
      (request.headers.origin !== undefined && request.headers.origin !== origin.origin) ||
      mode !== "navigate" ||
      destination !== "document"
    ) {
      return null;
    }
    try {
      await this.initialize();
      return await this.authenticateSession(request);
    } catch {
      return null;
    }
  }

  async handleRequest(request: IncomingMessage, response: ServerResponse): Promise<boolean> {
    response.setHeader("cache-control", "no-store");
    if (await this.handleLoginLink(request, response)) return true;
    const pathname = new URL(request.url ?? "/", "http://localhost").pathname;
    const sourceAllowed = this.isSourceAllowed(request);
    const shareOnly = this.isShareOnlyOrigin(request);
    const isLoginDocument =
      !shareOnly &&
      (request.method === "GET" || request.method === "HEAD") &&
      !request.headers.upgrade &&
      pathname !== "/api" &&
      !pathname.startsWith("/api/") &&
      (this.isBootstrapDocumentPath(pathname) || request.headers["sec-fetch-dest"] === "document") &&
      this.isHostAllowed(request);
    if (!sourceAllowed && !isLoginDocument) {
      response.writeHead(403).end("Forbidden");
      return true;
    }
    if (
      sourceAllowed &&
      (request.method === "GET" || request.method === "HEAD") &&
      PUBLIC_PWA_PATHS.has(pathname)
    ) {
      response.setHeader("cache-control", "no-cache");
      return false;
    }
    try {
      await this.initialize();
      if (sourceAllowed && (await this.handleLogin(request, response, shareOnly))) return true;
      const origin = sourceAllowed ? this.requestOrigin(request) : undefined;
      for (const provider of this.providers.values) {
        if (await provider.handleRequest?.(request, response, origin)) return true;
      }
    } catch {
      response.writeHead(503).end("Service unavailable");
      return true;
    }
    if (sourceAllowed && (await this.authenticate(request))) return false;
    if (isLoginDocument && this.loginHtml !== undefined) {
      response
        .writeHead(200, {
          "content-type": "text/html; charset=utf-8",
          "x-content-type-options": "nosniff",
          "content-security-policy": LOGIN_CSP,
        })
        .end(request.method === "HEAD" ? undefined : this.loginHtml);
      return true;
    }
    response
      .writeHead(sourceAllowed ? 401 : 403)
      .end(sourceAllowed ? "Unauthorized" : "Forbidden");
    return true;
  }

  private async handleLoginLink(
    request: IncomingMessage,
    response: ServerResponse,
  ): Promise<boolean> {
    const url = new URL(request.url ?? "/", "http://localhost");
    if (url.pathname !== "/" || !url.searchParams.has("token")) return false;
    if (this.isShareOnlyOrigin(request)) {
      response.writeHead(403).end("Forbidden");
      return true;
    }
    response.setHeader("cache-control", "no-store");
    response.setHeader("referrer-policy", "no-referrer");
    const origin = this.requestOrigin(request);
    const mode = request.headers["sec-fetch-mode"];
    const destination = request.headers["sec-fetch-dest"];
    if (
      !origin ||
      request.method !== "GET" ||
      request.headers.upgrade ||
      (request.headers.origin !== undefined && request.headers.origin !== origin.origin) ||
      (mode !== undefined && mode !== "navigate") ||
      (destination !== undefined && destination !== "document")
    ) {
      response.writeHead(403).end("Forbidden");
      return true;
    }
    try {
      await this.initialize();
      await this.accessToken.refresh();
      const credential = this.credential.value;
      const tokens = url.searchParams.getAll("token");
      if (
        !(await this.authenticateSession(request)) &&
        tokens.length === 1 &&
        this.accessToken.verify(tokens[0]!)?.()?.principal instanceof OwnerAccessPrincipal
      ) {
        await this.writeSessionCookie(request, response, origin, credential);
      }
      url.searchParams.delete("token");
      response.writeHead(303, { location: `./${url.search}` }).end();
    } catch {
      response.writeHead(503).end("Service unavailable");
    }
    return true;
  }

  private requestOrigin(request: IncomingMessage): URL | undefined {
    return (
      this.allowedOrigins.value.find((origin) => origin.host === request.headers.host) ??
      this.shareOnlyOrigins.value.find((origin) => origin.host === request.headers.host)
    );
  }

  private cookieName(origin: URL): string {
    const suffix = createHash("sha256")
      .update(`${origin.origin}\0${this.sessions.credentialId}`)
      .digest("hex")
      .slice(0, 16);
    return `${origin.protocol === "https:" ? "__Host-" : ""}harness_session_${suffix}`;
  }

  private sessionId(
    request: IncomingMessage,
    origin: URL,
    name = this.cookieName(origin),
  ): string | undefined {
    const prefix = `${name}=`;
    return request.headers.cookie
      ?.split(";")
      .map((part) => part.trim())
      .find((part) => part.startsWith(prefix))
      ?.slice(prefix.length);
  }

  private async authenticateSession(request: IncomingMessage): Promise<GatewayPeer | null> {
    const origin = this.requestOrigin(request);
    const id = origin && this.sessionId(request, origin);
    if (!origin || !id) return null;
    const session = await this.sessions.verify(id, origin.origin);
    if (!session) return null;
    const ownerAuthority = AccessAuthority.full(OwnerAccessPrincipal.create());
    return {
      surfaceId: session.surfaceId,
      authority: () => (session.active.value ? ownerAuthority : null),
    };
  }

  private async handleLogin(
    request: IncomingMessage,
    response: ServerResponse,
    shareOnly = false,
  ): Promise<boolean> {
    const path = new URL(request.url ?? "/", "http://localhost").pathname;
    const status = path === "/api/auth/status" && request.method === "GET";
    const login = !shareOnly && path === "/api/auth/login" && request.method === "POST";
    const logout = !shareOnly && path === "/api/auth/logout" && request.method === "POST";
    if (!status && !login && !logout) return false;
    response.setHeader("cache-control", "no-store");
    response.setHeader("content-type", "application/json; charset=utf-8");
    if (status) {
      const authenticated = Boolean(await this.authenticate(request));
      response.end(
        JSON.stringify({
          authRequired: true,
          authenticated,
        }),
      );
      return true;
    }
    const origin = this.requestOrigin(request)!;
    if (logout) {
      const name = this.cookieName(origin);
      const id = this.sessionId(request, origin, name);
      if (id) await this.sessions.revoke(id, origin.origin);
      response.setHeader(
        "set-cookie",
        `${name}=; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT${this.cookieAttributes(origin)}`,
      );
      response.end(JSON.stringify({ ok: true }));
      return true;
    }
    let password: string;
    try {
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of request) {
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        size += buffer.length;
        if (size > 16 * 1024) throw new Error("Login body too large");
        chunks.push(buffer);
      }
      const body: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      password =
        body !== null &&
        typeof body === "object" &&
        "password" in body &&
        typeof body.password === "string"
          ? body.password
          : "";
    } catch {
      response.writeHead(400).end(JSON.stringify({ ok: false, error: "Invalid request" }));
      return true;
    }
    await this.accessToken.refresh();
    const credential = this.credential.value;
    if (
      !timingSafeEqual(
        createHash("sha256").update(password).digest(),
        createHash("sha256").update(this.password.value).digest(),
      )
    ) {
      response.writeHead(401).end(JSON.stringify({ ok: false, error: "Invalid password" }));
      return true;
    }
    await this.writeSessionCookie(request, response, origin, credential);
    response.end(JSON.stringify({ ok: true }));
    return true;
  }

  private async writeSessionCookie(
    request: IncomingMessage,
    response: ServerResponse,
    origin: URL,
    credential: string,
  ): Promise<void> {
    if (credential !== this.credential.value) throw new Error("Credentials changed during login");
    const name = this.cookieName(origin);
    const previous = this.sessionId(request, origin, name);
    if (previous) await this.sessions.revoke(previous, origin.origin);
    if (credential !== this.credential.value) throw new Error("Credentials changed during login");
    const session = await this.sessions.create(origin.origin);
    const maxAge = Math.max(0, Math.ceil((session.expiresAt - Date.now()) / 1000));
    response.setHeader(
      "set-cookie",
      `${name}=${session.id}; Max-Age=${maxAge}; Expires=${new Date(session.expiresAt).toUTCString()}${this.cookieAttributes(origin)}`,
    );
  }

  private cookieAttributes(origin: URL): string {
    return `; HttpOnly; Path=/; SameSite=Lax${origin.protocol === "https:" ? "; Secure" : ""}`;
  }
}

export { serveStaticDist, type ServeStaticDistOptions } from "./static.ts";
