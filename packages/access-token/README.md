```ts
type AccessTokenServiceOptions =
  | { readonly token?: string } // Optional explicit override; the default token belongs to the injected database.
  | { readonly source: AccessTokenService }; // Reuses the host's state across runtime/DI boundaries.

class AccessTokenService {
  constructor(options?: AccessTokenServiceOptions); // Owners require SqliteService.
  readonly token: string; // Effective token after initialize(); reactive getter, shared by links and Bearer authentication.
  readonly configuredToken: string | undefined; // Explicit override; never replaces the persisted default.
  initialize(): Promise<void>; // Creates the default once and reads the committed winner before resolving.
  refresh(): Promise<void>; // Waits for pending writes, then observes rotation by other processes.
  verify(candidate: string): Promise<boolean>; // Refreshes the authority before comparing credential digests.
  reset(): Promise<void>; // Rotates an initialized default durably; rejects when an explicit override is set.
}
```
