```ts
interface HttpAccessControlOptions {
  readonly origins: Readonly<Ref<readonly string[]>>; // Reactive trusted HTTP(S) origins supplied by the host application.
  readonly password?: string; // Enables password login and cookie sessions.
  readonly token?: string; // Enables token authentication; missing credentials never grant access.
}

class HttpAccessControlService implements GatewayAuthenticator {
  constructor(options: HttpAccessControlOptions);
  isHostAllowed(request: IncomingMessage): boolean; // Checks Host only; resource handlers must still validate their own credentials.
  authenticate(request: IncomingMessage): Promise<GatewayPeer | null>; // Shared credential and browser-source checks for HTTP/WS.
  handleRequest(request: IncomingMessage, response: ServerResponse): Promise<boolean>; // true: response handled; false: authenticated request may proceed.
}
```
