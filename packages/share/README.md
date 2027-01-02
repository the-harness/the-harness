```ts
// @harness/share
type ShareId = Branded<"ShareId">; // 16-char base62 ID

// Extends @harness/access AccessPrincipal ("core:share:principal")
class ShareAccessPrincipal extends AccessPrincipal {
  readonly shareId: ShareId;
}

interface ShareRecord {
  readonly id: ShareId;
  readonly label?: string;
  readonly grants: readonly AccessGrant[];
  readonly createdAt: number;
}

interface CreateShareInput {
  readonly label?: string;
  readonly grants: readonly AccessGrant[];
}

interface CreatedShare {
  readonly share: ShareRecord;
  readonly secret: string; // 43-char base64url secret returned once on creation
}

interface UpdateShareInput {
  readonly id: ShareId;
  readonly label?: string;
  readonly grants?: readonly AccessGrant[];
}

interface ShareServiceHooks {
  readonly revoke: HookSlot<ShareId, void>;
}

class ShareService {
  readonly hooks: ShareServiceHooks;
  readonly shares: ShallowReactive<ReadonlyMap<ShareId, ShareRecord>>;
  create(input: CreateShareInput): CreatedShare; // Rejects empty, fallback, inactive, or AllAccessCapabilities grants
  update(input: UpdateShareInput): ShareRecord | undefined; // Live-updates label/grants for connected peers
  revoke(id: ShareId): boolean; // Deletes share, clears reactive authority refs, and fires hooks.revoke
  revokeWhere(predicate: (resource: AccessResource) => boolean): number; // Revokes all shares whose grant paths match predicate
  verify(id: ShareId, secret: string): Readonly<Ref<AccessAuthority | null>> | null; // Constant-time SHA-256 verification returning reactive authority ref
  authority(id: ShareId): Readonly<Ref<AccessAuthority | null>> | null; // Reactive authority ref tracking updates, revocation, and ExpiresAtAccessConstraint
}

// @harness/share/contract
const ShareStateSyncContract: StateSyncContract<{
  items: StateSyncArrayEndpoint<ZodType<ShareRecord>, false>;
}>;

const ShareRpcContract: RpcContract<{
  create: CallEndpoint<ZodType<CreateShareInput>, ZodType<CreatedShare>>;
  update: CallEndpoint<ZodType<UpdateShareInput>, ZodOptional<ZodType<ShareRecord>>>;
  revoke: CallEndpoint<ZodType<{ id: ShareId }>, ZodBoolean>;
}>;

// @harness/share/setups
function useShareStateSyncHandlers(): void; // Guarded by Gateway AllAccessCapabilities; filters shares by policy.covers(caller, item.grants)
function useShareRpcHandlers(): void; // Guarded by Gateway AllAccessCapabilities; enforces policy.covers(caller, grants) on create, update, and revoke
function useShareRevocationHooks(shares: ShareService): void; // Revokes share grants when a session or workspace is removed

// @harness/share/http
// Implements @harness/http-access-control HttpAccessProvider; binds share revocation to sessions.revokeScope("share:<id>")
function createShareHttpProvider(shares: ShareService, sessions: HttpSessionService): HttpAccessProvider;

// @harness/share/ui
interface ShareTransportProps {
  readonly share: ShareRecord;
  readonly secret: string;
}

// Extensible interface: share transport/serving methods (e.g. host, cloudflared, p2p) registered via UiShareService.useTransport()
interface ShareTransport {
  readonly id: string;
  readonly label: string;
  readonly component: Component<ShareTransportProps>; // Rendered in ShareDialog for this transport
  readonly settingsComponent?: Component; // Optional section rendered in SharedLinksSettingsPanel
}

interface ShareDialogTarget {
  readonly sessionId: SessionId;
  readonly label?: string;
}

class UiShareService {
  readonly shares: ComputedRef<readonly ShareRecord[]>;
  readonly transports: ComputedRef<readonly ShareTransport[]>;
  readonly dialogTarget: Readonly<Ref<ShareDialogTarget | undefined>>;
  readonly canManage: ComputedRef<boolean>;
  useTransport(transport: ShareTransport): void; // Registers transport via OrderedMap in active EffectScope
  openDialog(target: ShareDialogTarget): void;
  closeDialog(): void;
  create(input: CreateShareInput): Promise<CreatedShare>;
  update(input: UpdateShareInput): Promise<ShareRecord | undefined>;
  revoke(id: ShareId): Promise<boolean>;
}

// @harness/share/workbench
function useShareWorkbench(): void; // Registers Shared Links settings section, session context menu action, and command when caller can manage shares
```
