```ts
// @harness/access-token
type AccessTokenId = Branded<"AccessTokenId">; // 12-char base62 ID

// Extends @harness/access AccessPrincipal ("core:access-token:principal")
class AccessTokenPrincipal extends AccessPrincipal {
  readonly tokenId: AccessTokenId;
  readonly name: string;
}

interface AccessTokenSummary {
  readonly id: AccessTokenId;
  readonly name: string;
  readonly tokenPrefix: string; // "htk_<12charId>"
  readonly grants: readonly AccessGrant[];
  readonly createdAt: number;
  readonly lastUsedAt?: number;
}

interface CreateAccessTokenInput {
  readonly name: string;
  readonly grants: readonly AccessGrant[];
}

interface CreatedAccessToken {
  readonly summary: AccessTokenSummary;
  readonly token: string; // "htk_<12charId>_<43charSecret>" returned once on creation
}

class AccessTokenService {
  constructor(token?: string); // Requires SqliteService
  readonly token: string; // Effective owner root token after initialize(); shared by login links and Bearer authentication
  readonly configuredToken: string | undefined; // Explicit override; never replaces the persisted default
  readonly tokens: ShallowReactive<ReadonlyMap<AccessTokenId, AccessTokenSummary>>;
  initialize(): Promise<void>; // Idempotently loads access_tokens and scoped_access_tokens (also registered via onServiceInit)
  refresh(): Promise<void>; // Waits for pending writes, then observes root token rotation by other processes
  verify(candidate: string): (() => AccessAuthority | null) | null; // Synchronously verifies owner root token or scoped htk_ token and returns a live reactive authority getter
  reset(): Promise<void>; // Rotates an initialized default root token durably; rejects when an explicit override is set
  create(input: CreateAccessTokenInput): CreatedAccessToken; // Persists a scoped htk_ token with at least one active grant
  revoke(id: AccessTokenId): boolean; // Deletes a scoped htk_ token and immediately invalidates live authority getters
}

// @harness/access-token/contract
const AccessTokensStateSyncContract: StateSyncContract<{
  items: StateSyncArrayEndpoint<ZodType<AccessTokenSummary>, false>;
}>;

const AccessTokensRpcContract: RpcContract<{
  create: CallEndpoint<ZodType<CreateAccessTokenInput>, ZodType<CreatedAccessToken>>;
  revoke: CallEndpoint<ZodType<{ id: AccessTokenId }>, ZodBoolean>;
}>;

// @harness/access-token/setups
function useAccessTokensStateSyncHandlers(): void; // Guarded by Gateway AllAccessCapabilities; filters items by policy.covers(caller, item.grants)
function useAccessTokensRpcHandlers(): void; // Guarded by Gateway AllAccessCapabilities; enforces policy.covers(caller, grants) on create and revoke
```
