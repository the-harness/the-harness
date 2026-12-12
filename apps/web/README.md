```ts
function createWebServer(options?: InlineConfig): Promise<WebServer>; // Authenticated outer HTTP/WS entry; internal Vite uses middleware/custom without listening separately
interface WebServer {
  readonly accessToken: AccessTokenService; // Reuses persistent token from the same DB; overridable via HARNESS_TOKEN, reset default token with --reset-token
  readonly loginUrl: Readonly<Ref<string | undefined>>; // Startup login URL; prefers HARNESS_ORIGIN, otherwise uses listening address and actual port
  readonly database: SqliteService; // Shared connection and write queue held by outer layer, borrowed by business HMR
  readonly httpServer: HttpServer; // Sole network listening entry
  readonly vite: ViteDevServer; // Internal module and HMR runtime
  listen(): Promise<void>; // Listens on configured port; fails if port is in use
  close(): Promise<void>; // Closes connections, Vite, and attached scope
}
interface ServerOptions {
  readonly accessToken?: AccessTokenService; // Borrows host token; standalone scope uses its DB default token or HARNESS_TOKEN
  readonly database?: SqliteService; // Borrows host database; opens HARNESS_DATA_DIR/harness.db if omitted
  readonly extensionHostWorkerPath?: string; // Extension host worker entry
  readonly deepSeekApiKey?: string; // Explicit credential for built-in DeepSeek, read from DEEPSEEK_API_KEY by Web entry
  readonly mockLlm?: boolean; // Assembles deterministic model for testing
}
function createServerScope(options?: ServerOptions): Scope;
function resolveWebAccessOptions(options: WebAccessOptions): HttpAccessControlOptions; // Resolves trusted origins and optional fixed password; HARNESS_ORIGIN specifies public reverse-proxy origin
function createServerOrigins(server: HttpServer | null, host?: string, protocol?: "http:" | "https:"): Readonly<Ref<readonly string[]>>; // Updates actual listening origins on listening/close events; protocol defaults to http:
interface WebAccessOptions {
  readonly origins: Readonly<Ref<readonly string[]>>; // Reactive trusted origins actually listened on by the server
  readonly password?: string; // HARNESS_PASSWORD; uses unified backend token login when unset
}
```
