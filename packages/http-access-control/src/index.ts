import type { IncomingMessage, ServerResponse } from "node:http";
import {
  createPasswordAuthHandler,
  createTokenAuthenticator,
  type GatewayAuthenticator,
  type GatewayPeer,
  type PasswordAuthHandler,
} from "@harness/gateway";
import { computed, type ComputedRef, type Ref } from "reactivity";

export interface HttpAccessControlOptions {
  readonly origins: Readonly<Ref<readonly string[]>>;
  readonly password?: string;
  readonly token?: string;
}

export class HttpAccessControlService implements GatewayAuthenticator {
  private readonly login: PasswordAuthHandler;
  private readonly token: GatewayAuthenticator | undefined;
  private readonly allowedOrigins: ComputedRef<URL[]>;

  constructor(options: HttpAccessControlOptions) {
    this.login = createPasswordAuthHandler({ password: options.password, authRequired: true });
    this.token = options.token ? createTokenAuthenticator({ tokens: [options.token] }) : undefined;
    this.allowedOrigins = computed(() => options.origins.value.map((origin) => new URL(origin)));
  }

  isHostAllowed(request: IncomingMessage): boolean {
    return this.allowedOrigins.value.some((origin) => origin.host === request.headers.host);
  }

  private allowedSource(request: IncomingMessage): boolean {
    if (!this.isHostAllowed(request) || request.headers["sec-fetch-site"] === "cross-site") return false;
    const origin = request.headers.origin;
    if (origin !== undefined) return this.allowedOrigins.value.some((url) => url.origin === origin);
    // Browsers send Origin for mutations and WebSocket handshakes; native clients use Bearer.
    return (
      (request.method === "GET" && !request.headers.upgrade) ||
      request.method === "HEAD" ||
      Boolean(request.headers.authorization?.startsWith("Bearer "))
    );
  }

  async authenticate(request: IncomingMessage): Promise<GatewayPeer | null> {
    if (!this.allowedSource(request)) return null;
    try {
      return (
        (await this.token?.authenticate(request)) ?? (await this.login.authenticator.authenticate(request))
      );
    } catch {
      return null;
    }
  }

  async handleRequest(request: IncomingMessage, response: ServerResponse): Promise<boolean> {
    if (!this.allowedSource(request)) {
      response.writeHead(403).end("Forbidden");
      return true;
    }
    try {
      if (await this.login.handleRequest(request, response)) return true;
    } catch {
      response.writeHead(400).end("Invalid request");
      return true;
    }
    if (await this.authenticate(request)) return false;
    response.writeHead(401).end("Unauthorized");
    return true;
  }
}
