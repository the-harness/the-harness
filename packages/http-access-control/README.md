```ts
interface HttpAccessControlOptions {
  readonly origins: Readonly<Ref<readonly string[]>>; // Reactive trusted HTTP(S) origins supplied by the host application
  readonly shareOnlyOrigins?: Readonly<Ref<readonly string[]>>; // Reactive public origins (e.g. tunnels, relays) that only admit provider/share auth and block Owner login
  readonly password?: string; // Optional fixed password; otherwise password login accepts the shared backend token
  readonly loginHtml?: string; // Pre-formatted login document served with strict CSP to unauthenticated non-API document requests
}

function resolveHttpAccessOptions(options: HttpAccessControlOptions): HttpAccessControlOptions; // Validates and prepends HARNESS_ORIGIN while preserving password and loginHtml
function createServerOrigins(server: HttpServer | null, host?: string, protocol?: "http:" | "https:"): Readonly<Ref<readonly string[]>>; // Tracks actual listening HTTP(S) origins across listening/close events

// Extensible interface: external HTTP/WS credential verifiers and auth routes plugged into HttpAccessControlService
interface HttpAccessProvider {
  authenticate(request: IncomingMessage, origin: URL | undefined): Promise<GatewayPeer | null> | GatewayPeer | null;
  handleRequest?(request: IncomingMessage, response: ServerResponse, origin: URL | undefined): Promise<boolean>;
}

class HttpAccessControlService implements GatewayHttpAuthenticator {
  constructor(options: HttpAccessControlOptions); // Requires SqliteService and AccessTokenService; issues origin- and credential-bound 30-day sessions
  initialize(): Promise<void>; // Initializes the persistent token and browser-session authority before listening
  readonly loginUrl: Readonly<Ref<string | undefined>>; // Token-bearing root URL for the first trusted origin; undefined when none is available
  readonly sessions: HttpSessionService; // Shared origin- and scope-bound HTTP session store
  useProvider(provider: HttpAccessProvider): void; // Registers provider via OrderedList in current EffectScope
  isHostAllowed(request: IncomingMessage): boolean; // Checks Host only; resource handlers must still validate their own credentials
  isBootstrapDocumentPath(pathname: string): boolean; // Recognizes "/", "*.html", and "/s/<shareId>" entry document paths
  authenticate(request: IncomingMessage): Promise<GatewayPeer | null>; // Shared credential and browser-source checks for HTTP/WS
  authenticateNavigation(request: IncomingMessage): Promise<GatewayPeer | null>; // Verifies top-level GET document navigation with Owner session cookie
  handleRequest(request: IncomingMessage, response: ServerResponse): Promise<boolean>; // Sets no-store, handles token login link, auth/provider routes, unauthenticated login HTML, and admission; true: handled, false: admitted
}

function serveStaticDist(pathname: string, request: IncomingMessage, response: ServerResponse, options: { readonly distDir: string; readonly csp?: string }): Promise<void>; // Serves built static assets with SPA index.html fallback and optional HTML CSP header
```
