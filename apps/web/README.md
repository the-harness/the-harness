```ts
function createWebServer(options?: InlineConfig): Promise<WebServer>; // Authenticated outer HTTP/WS entry; internal Vite uses middleware/custom without listening separately
interface WebServer {
  readonly accessToken: AccessTokenService; // Reuses persistent token from the same DB; overridable via HARNESS_TOKEN, reset default token with --reset-token
  readonly loginUrl: Readonly<Ref<string | undefined>>; // Startup login URL; prefers HARNESS_ORIGIN, otherwise uses listening address and actual port
  readonly httpServer: HttpServer; // Sole network listening entry
  readonly vite: ViteDevServer; // Internal module and HMR runtime
  listen(): Promise<void>; // Listens on configured port; fails if port is in use
  close(): Promise<void>; // Closes connections, Vite, and attached scope
}
interface ServerOptions {
  readonly dataDir?: string; // Explicit data directory override (defaults to HARNESS_DATA_DIR or .harness/data)
  readonly browserProxyCertsDir?: string; // Explicit browser proxy CA certificate directory
  readonly extensionHostWorkerPath?: string; // Extension host worker entry
  readonly deepSeekApiKey?: string; // Explicit credential for built-in DeepSeek
  readonly mockLlm?: boolean; // Assembles deterministic model for testing
  readonly harnessId?: HarnessId; // Optional seed ID for HarnessIdentityService
}
function createServerScope(options?: ServerOptions): Scope;
function createWebGatewayRouter(scope: Scope, registry: HarnessRegistry): GatewayRouter; // Assembles Gateway-root transport, AccessTokens RPC/StateSync handlers, and GatewayRouter
```
