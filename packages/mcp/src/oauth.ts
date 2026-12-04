import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { SecretStorageService } from "@harness/secret-storage";
import { auth, UnauthorizedError, type OAuthClientProvider } from "@modelcontextprotocol/sdk/client/auth.js";
import type {
  OAuthClientInformationMixed,
  OAuthClientMetadata,
  OAuthTokens,
} from "@modelcontextprotocol/sdk/shared/auth.js";

const SECRET_EXTENSION_ID = "harness.mcp";
const OAUTH_TIMEOUT_MS = 5 * 60_000;

export interface McpOAuthOptions {
  readonly clientId?: string;
  readonly clientSecret?: string;
  readonly scopes?: readonly string[];
  readonly callbackPort?: number;
}

interface StoredOAuthState {
  client?: OAuthClientInformationMixed;
  tokens?: OAuthTokens;
  codeVerifier?: string;
  serverUrl?: string;
}

interface PendingAuthFlow {
  readonly state: string;
  readonly server: Server;
  readonly timer: ReturnType<typeof setTimeout>;
}

function secretKeyFor(serverId: string, url: string): string {
  const hash = createHash("sha256").update(`${serverId}\0${url}`).digest("hex").slice(0, 16);
  return `oauth:${hash}`;
}

export class McpOAuthStore {
  private readonly memory = new Map<string, StoredOAuthState>();
  private readonly secrets?: SecretStorageService;

  constructor(secrets?: SecretStorageService) {
    this.secrets = secrets;
  }

  read(serverId: string, url: string): StoredOAuthState {
    const key = secretKeyFor(serverId, url);
    if (this.secrets) {
      const raw = this.secrets.get(SECRET_EXTENSION_ID, key);
      if (raw) {
        try {
          return JSON.parse(raw) as StoredOAuthState;
        } catch {
          return {};
        }
      }
    }
    return this.memory.get(key) ?? {};
  }

  write(serverId: string, url: string, next: StoredOAuthState): void {
    const key = secretKeyFor(serverId, url);
    this.memory.set(key, next);
    if (this.secrets) {
      this.secrets.store(SECRET_EXTENSION_ID, key, JSON.stringify(next));
    }
  }

  clear(serverId: string, url: string, scope: "all" | "client" | "tokens" | "verifier"): void {
    const key = secretKeyFor(serverId, url);
    if (scope === "all") {
      this.memory.delete(key);
      this.secrets?.delete(SECRET_EXTENSION_ID, key);
      return;
    }
    const current = this.read(serverId, url);
    const updated: StoredOAuthState = {
      ...current,
      ...(scope === "client" ? { client: undefined } : {}),
      ...(scope === "tokens" ? { tokens: undefined } : {}),
      ...(scope === "verifier" ? { codeVerifier: undefined } : {}),
    };
    this.write(serverId, url, updated);
  }

  hasTokens(serverId: string, url: string): boolean {
    return Boolean(this.read(serverId, url).tokens?.access_token);
  }
}

export class McpOAuthCoordinator {
  private readonly store: McpOAuthStore;
  private readonly pending = new Map<string, PendingAuthFlow>();

  constructor(secrets?: SecretStorageService) {
    this.store = new McpOAuthStore(secrets);
  }

  hasTokens(serverId: string, url: string): boolean {
    return this.store.hasTokens(serverId, url);
  }

  isPending(serverId: string): boolean {
    return this.pending.has(serverId);
  }

  createPassiveProvider(
    serverId: string,
    url: string,
    options?: McpOAuthOptions,
  ): OAuthClientProvider {
    return {
      ...this.buildProvider(serverId, url, options, {
        redirectUrl: undefined,
        onRedirect: () => {
          throw new UnauthorizedError("OAuth authorization required");
        },
      }),
      prepareTokenRequest: () => {
        throw new UnauthorizedError("OAuth authorization required");
      },
    };
  }

  async beginInteractiveAuth(
    serverId: string,
    url: string,
    options: McpOAuthOptions | undefined,
    callbacks: {
      onAuthorized: () => void;
      onFailed: (error: Error) => void;
      onStateChange: () => void;
    },
  ): Promise<{ authUrl?: string; state?: string; alreadyConnected?: boolean }> {
    this.cancelAuth(serverId);

    const state = randomBytes(24).toString("hex");
    let capturedAuthUrl: string | undefined;

    const { server, port } = await startCallbackServer((req, res) => {
      void this.handleCallback(req, res, serverId, url, options, state, callbacks);
    }, options?.callbackPort);

    const redirectUrl = `http://127.0.0.1:${port}/callback`;
    const timer = setTimeout(() => {
      this.cancelAuth(serverId);
      callbacks.onFailed(new Error("OAuth authorization timed out"));
    }, OAUTH_TIMEOUT_MS);

    this.pending.set(serverId, { state, server, timer });
    callbacks.onStateChange();

    const provider = this.buildProvider(serverId, url, options, {
      redirectUrl,
      state,
      onRedirect: (target) => {
        capturedAuthUrl = target.toString();
      },
    });

    try {
      const result = await auth(provider, { serverUrl: url });
      if (result === "AUTHORIZED") {
        this.cancelAuth(serverId);
        callbacks.onAuthorized();
        return { alreadyConnected: true };
      }
      if (!capturedAuthUrl) {
        throw new Error("OAuth flow did not produce an authorization URL");
      }
      return { authUrl: capturedAuthUrl, state };
    } catch (error) {
      this.cancelAuth(serverId);
      throw error;
    }
  }

  cancelAuth(serverId: string): void {
    const flow = this.pending.get(serverId);
    if (!flow) return;
    this.pending.delete(serverId);
    clearTimeout(flow.timer);
    flow.server.close();
  }

  signOut(serverId: string, url: string): void {
    this.cancelAuth(serverId);
    this.store.clear(serverId, url, "tokens");
  }

  clearAll(serverId: string, url: string): void {
    this.cancelAuth(serverId);
    this.store.clear(serverId, url, "all");
  }

  dispose(): void {
    for (const serverId of [...this.pending.keys()]) {
      this.cancelAuth(serverId);
    }
  }

  private async handleCallback(
    req: IncomingMessage,
    res: ServerResponse,
    serverId: string,
    url: string,
    options: McpOAuthOptions | undefined,
    expectedState: string,
    callbacks: {
      onAuthorized: () => void;
      onFailed: (error: Error) => void;
    },
  ): Promise<void> {
    const reqUrl = new URL(req.url ?? "/", "http://127.0.0.1");
    if (reqUrl.pathname !== "/callback") {
      res.writeHead(404).end("Not Found");
      return;
    }

    const oauthError = reqUrl.searchParams.get("error");
    if (oauthError) {
      const desc = reqUrl.searchParams.get("error_description") ?? oauthError;
      sendHtml(res, 400, "Authorization Failed", desc);
      this.cancelAuth(serverId);
      callbacks.onFailed(new Error(`OAuth error: ${desc}`));
      return;
    }

    const code = reqUrl.searchParams.get("code") ?? "";
    const returnedState = reqUrl.searchParams.get("state") ?? "";
    if (!code || !safeStateEquals(returnedState, expectedState)) {
      sendHtml(res, 400, "Invalid Authorization Callback", "Missing code or state mismatch.");
      this.cancelAuth(serverId);
      callbacks.onFailed(new Error("OAuth callback state mismatch or missing code"));
      return;
    }

    const address = this.pending.get(serverId)?.server.address();
    const port = typeof address === "object" && address ? address.port : options?.callbackPort ?? 0;
    const provider = this.buildProvider(serverId, url, options, {
      redirectUrl: `http://127.0.0.1:${port}/callback`,
      state: expectedState,
      onRedirect: () => {},
    });

    try {
      const result = await auth(provider, { serverUrl: url, authorizationCode: code });
      if (result !== "AUTHORIZED") {
        throw new Error("Token exchange did not complete authorization");
      }
      sendHtml(res, 200, "Authorization Complete", "You can close this tab and return to Harness.");
      this.cancelAuth(serverId);
      callbacks.onAuthorized();
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error));
      sendHtml(res, 500, "Authorization Failed", err.message);
      this.cancelAuth(serverId);
      callbacks.onFailed(err);
    }
  }

  private buildProvider(
    serverId: string,
    url: string,
    options: McpOAuthOptions | undefined,
    flow: {
      readonly redirectUrl: string | undefined;
      readonly state?: string;
      readonly onRedirect: (authorizationUrl: URL) => void;
    },
  ): OAuthClientProvider {
    const scope = options?.scopes?.length ? options.scopes.join(" ") : undefined;
    return {
      get redirectUrl() {
        return flow.redirectUrl;
      },
      get clientMetadata(): OAuthClientMetadata {
        return {
          client_name: "Harness",
          redirect_uris: flow.redirectUrl ? [flow.redirectUrl] : [],
          grant_types: ["authorization_code", "refresh_token"],
          response_types: ["code"],
          token_endpoint_auth_method: options?.clientSecret ? "client_secret_post" : "none",
          scope,
        };
      },
      state: flow.state ? () => flow.state! : undefined,
      clientInformation: () => {
        if (options?.clientId) {
          return {
            client_id: options.clientId,
            client_secret: options.clientSecret,
          };
        }
        return this.store.read(serverId, url).client;
      },
      saveClientInformation: (clientInformation) => {
        const current = this.store.read(serverId, url);
        this.store.write(serverId, url, { ...current, client: clientInformation, serverUrl: url });
      },
      tokens: () => this.store.read(serverId, url).tokens,
      saveTokens: (tokens) => {
        const current = this.store.read(serverId, url);
        this.store.write(serverId, url, { ...current, tokens, serverUrl: url });
      },
      redirectToAuthorization: (authorizationUrl) => {
        flow.onRedirect(authorizationUrl);
      },
      saveCodeVerifier: (codeVerifier) => {
        const current = this.store.read(serverId, url);
        this.store.write(serverId, url, { ...current, codeVerifier });
      },
      codeVerifier: () => {
        const verifier = this.store.read(serverId, url).codeVerifier;
        if (!verifier) throw new Error("Missing PKCE code verifier");
        return verifier;
      },
      invalidateCredentials: (scopeToClear) => {
        if (scopeToClear === "discovery") return;
        this.store.clear(serverId, url, scopeToClear);
      },
    };
  }
}

function safeStateEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  return bufA.length === bufB.length && timingSafeEqual(bufA, bufB);
}

function sendHtml(res: ServerResponse, status: number, title: string, message: string): void {
  const escapedTitle = escapeHtml(title);
  const escapedMsg = escapeHtml(message);
  res.writeHead(status, { "content-type": "text/html; charset=utf-8" });
  res.end(
    `<!doctype html><html><head><meta charset="utf-8"><title>${escapedTitle}</title>` +
      `<style>body{font-family:system-ui,sans-serif;background:#191a1b;color:#e5e7eb;display:grid;place-items:center;min-height:100vh;margin:0}` +
      `.card{max-width:420px;padding:24px 28px;border:1px solid #333;border-radius:8px;background:#202124}h1{font-size:18px;margin:0 0 8px}p{margin:0;color:#9ca3af;line-height:1.5}</style>` +
      `</head><body><div class="card"><h1>${escapedTitle}</h1><p>${escapedMsg}</p></div></body></html>`,
  );
}

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function startCallbackServer(
  handler: (req: IncomingMessage, res: ServerResponse) => void,
  preferredPort?: number,
): Promise<{ server: Server; port: number }> {
  return new Promise((resolve, reject) => {
    const server = createServer(handler);
    server.once("error", reject);
    server.listen(preferredPort ?? 0, "127.0.0.1", () => {
      server.removeListener("error", reject);
      const addr = server.address();
      if (!addr || typeof addr === "string") {
        server.close();
        reject(new Error("Failed to bind OAuth callback server"));
        return;
      }
      resolve({ server, port: addr.port });
    });
  });
}
