```ts
interface HttpSessionServiceOptions {
  readonly credential: Readonly<Ref<string>>; // Current Owner authentication identity; changes invalidate previously issued Owner (scope = "") sessions while preserving scoped sessions.
}

interface HttpSession {
  readonly id: string; // Random bearer secret returned only on creation; SQLite stores its digest.
  readonly expiresAt: number; // Absolute expiration in Unix milliseconds, 30 days after creation.
}

interface VerifiedHttpSession {
  readonly surfaceId: string; // Stable persistent identifier for this browser session.
  readonly active: Readonly<Ref<boolean>>; // Reactive liveness state reflecting revocation, credential rotation, and expiration.
}

class HttpSessionService {
  constructor(options: HttpSessionServiceOptions); // Requires SqliteService.
  readonly credentialId: string; // Opaque digest of the active credential identity after initialize(); changes when credential or database salt changes.
  initialize(): Promise<void>; // Initializes credential identity, restores active sessions, and expires old sessions before admission.
  create(origin: string, scope?: string): Promise<HttpSession>; // Requires initialization; persists origin- and scope-bound session (defaults scope to "").
  verify(id: string, origin: string, scope?: string): Promise<VerifiedHttpSession | null>; // Verifies revocation, origin, scope, and expiration.
  revoke(id: string, origin: string, scope?: string): Promise<void>; // Requires initialization; deletes session matching digest, origin, and scope.
  revokeScope(scope: string): void; // Synchronously invalidates and deletes all sessions matching scope.
}
```
