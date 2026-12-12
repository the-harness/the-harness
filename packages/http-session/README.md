```ts
interface HttpSessionServiceOptions {
  readonly credential: Readonly<Ref<string>>; // Current authentication identity; changes invalidate previously issued sessions.
}

interface HttpSession {
  readonly id: string; // Random bearer secret returned only on creation; SQLite stores its digest.
  readonly expiresAt: number; // Absolute expiration in Unix milliseconds, 30 days after creation.
}

class HttpSessionService {
  constructor(options: HttpSessionServiceOptions); // Requires SqliteService.
  readonly credentialId: string; // Opaque digest of the active credential identity after initialize(); changes when credential or database salt changes.
  initialize(): Promise<void>; // Initializes credential identity and expires old sessions before admission.
  create(origin: string): Promise<HttpSession>; // Requires initialization; returns after persistence succeeds.
  verify(id: string, origin: string): Promise<GatewayPeer | null>; // Reads committed revocation, origin, credential identity and server-side expiration.
  revoke(id: string, origin: string): Promise<void>; // Requires initialization; returns after deletion is durable.
}
```
