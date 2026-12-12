import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { AccessTokenService } from "@harness/access-token";
import { inject, InstantiationService } from "@harness/di";
import type { GatewayAuthenticator, GatewayPeer } from "@harness/gateway";
import { HttpSessionService } from "@harness/http-session";
import { computed, type ComputedRef, type Ref } from "reactivity";

export interface HttpAccessControlOptions {
  readonly origins: Readonly<Ref<readonly string[]>>;
  readonly password?: string;
}

export class HttpAccessControlService implements GatewayAuthenticator {
  readonly loginUrl: Readonly<Ref<string | undefined>>;
  private readonly accessToken = inject(AccessTokenService);
  private readonly sessions: HttpSessionService;
  private readonly credential: ComputedRef<string>;
  private readonly password: ComputedRef<string>;
  private readonly allowedOrigins: ComputedRef<URL[]>;

  constructor(options: HttpAccessControlOptions) {
    this.password = computed(() => options.password || this.accessToken.token);
    this.credential = computed(() => JSON.stringify([
      options.password ?? null,
      this.accessToken.token,
      this.accessToken.configuredToken !== undefined,
    ]));
    this.sessions = inject(InstantiationService).createInstance(HttpSessionService, {
      credential: this.credential,
    });
    this.allowedOrigins = computed(() => options.origins.value.map((origin) => new URL(origin)));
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

  isHostAllowed(request: IncomingMessage): boolean {
    return this.allowedOrigins.value.some((origin) => origin.host === request.headers.host);
  }

  private isSourceAllowed(request: IncomingMessage): boolean {
    const site = request.headers["sec-fetch-site"];
    if (
      !this.isHostAllowed(request) ||
      (site !== undefined && site !== "same-origin" && site !== "none")
    ) return false;
    const origin = request.headers.origin;
    if (origin !== undefined) return this.requestOrigin(request)?.origin === origin;
    const bearer = Boolean(request.headers.authorization?.startsWith("Bearer "));
    // Cookie-bearing script/image requests may omit Origin. Require browser provenance or Bearer.
    return (
      bearer ||
      (!request.headers.upgrade &&
        (request.method === "GET" || request.method === "HEAD") &&
        (!request.headers.cookie || site === "same-origin" || site === "none"))
    );
  }

  async authenticate(request: IncomingMessage): Promise<GatewayPeer | null> {
    if (!this.isSourceAllowed(request)) return null;
    try {
      await this.initialize();
      await this.accessToken.refresh();
      const authorization = request.headers.authorization;
      if (authorization?.startsWith("Bearer ") && await this.accessToken.verify(authorization.slice(7).trim())) {
        return { surfaceId: randomUUID(), role: "owner" };
      }
      return await this.authenticateSession(request);
    } catch {
      return null;
    }
  }

  async handleRequest(request: IncomingMessage, response: ServerResponse): Promise<boolean> {
    if (!this.isSourceAllowed(request)) {
      response.writeHead(403).end("Forbidden");
      return true;
    }
    try {
      await this.initialize();
      await this.accessToken.refresh();
      if (await this.handleLogin(request, response)) return true;
    } catch {
      response.writeHead(503).end("Service unavailable");
      return true;
    }
    if (await this.authenticate(request)) return false;
    response.writeHead(401).end("Unauthorized");
    return true;
  }

  async handleLoginLink(request: IncomingMessage, response: ServerResponse): Promise<boolean> {
    const url = new URL(request.url ?? "/", "http://localhost");
    if (url.pathname !== "/" || !url.searchParams.has("token")) return false;
    response.setHeader("cache-control", "no-store");
    response.setHeader("referrer-policy", "no-referrer");
    const origin = this.requestOrigin(request);
    const mode = request.headers["sec-fetch-mode"];
    const destination = request.headers["sec-fetch-dest"];
    if (
      !origin || request.method !== "GET" || request.headers.upgrade ||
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
        tokens.length === 1 && await this.accessToken.verify(tokens[0]!)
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
    return this.allowedOrigins.value.find((origin) => origin.host === request.headers.host);
  }

  private cookieName(origin: URL): string {
    const suffix = createHash("sha256")
      .update(`${origin.origin}\0${this.sessions.credentialId}`)
      .digest("hex")
      .slice(0, 16);
    return `${origin.protocol === "https:" ? "__Host-" : ""}harness_session_${suffix}`;
  }

  private sessionId(request: IncomingMessage, origin: URL, name = this.cookieName(origin)): string | undefined {
    const prefix = `${name}=`;
    return request.headers.cookie?.split(";")
      .map((part) => part.trim())
      .find((part) => part.startsWith(prefix))?.slice(prefix.length);
  }

  private async authenticateSession(request: IncomingMessage): Promise<GatewayPeer | null> {
    const origin = this.requestOrigin(request);
    const id = origin && this.sessionId(request, origin);
    return origin && id ? this.sessions.verify(id, origin.origin) : null;
  }

  private async handleLogin(request: IncomingMessage, response: ServerResponse): Promise<boolean> {
    const path = new URL(request.url ?? "/", "http://localhost").pathname;
    const status = path === "/api/auth/status" && request.method === "GET";
    const login = path === "/api/auth/login" && request.method === "POST";
    const logout = path === "/api/auth/logout" && request.method === "POST";
    if (!status && !login && !logout) return false;
    response.setHeader("cache-control", "no-store");
    response.setHeader("content-type", "application/json; charset=utf-8");
    if (status) {
      response.end(JSON.stringify({
        authRequired: true,
        authenticated: Boolean(await this.authenticateSession(request)),
      }));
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
      password = body !== null && typeof body === "object" &&
        "password" in body && typeof body.password === "string" ? body.password : "";
    } catch {
      response.writeHead(400).end(JSON.stringify({ ok: false, error: "Invalid request" }));
      return true;
    }
    await this.accessToken.refresh();
    const credential = this.credential.value;
    if (!timingSafeEqual(
      createHash("sha256").update(password).digest(),
      createHash("sha256").update(this.password.value).digest(),
    )) {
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
