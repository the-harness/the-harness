```ts
interface HttpAccessControlOptions {
  readonly origins: Readonly<Ref<readonly string[]>>; // Reactive trusted HTTP(S) origins supplied by the host application.
  readonly password?: string; // Optional fixed password; otherwise password login accepts the shared backend token.
}

class HttpAccessControlService implements GatewayAuthenticator {
  constructor(options: HttpAccessControlOptions); // Requires SqliteService and AccessTokenService; issues origin- and credential-bound 30-day sessions.
  initialize(): Promise<void>; // Initializes the persistent token and browser-session authority before listening.
  readonly loginUrl: Readonly<Ref<string | undefined>>; // Token-bearing root URL for the first trusted origin; undefined when none is available.
  isHostAllowed(request: IncomingMessage): boolean; // Checks Host only; resource handlers must still validate their own credentials.
  authenticate(request: IncomingMessage): Promise<GatewayPeer | null>; // Shared credential and browser-source checks for HTTP/WS.
  handleLoginLink(request: IncomingMessage, response: ServerResponse): Promise<boolean>; // Handle before serving a document: exchange a root navigation token for a Cookie and redirect to a clean URL.
  handleRequest(request: IncomingMessage, response: ServerResponse): Promise<boolean>; // true: response handled; false: authenticated request may proceed.
}
```
