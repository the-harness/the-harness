```ts
// @harness/access
// Extensible interface: subclass with @variant("<author>:<package>:<name>") to define pure caller identities.
abstract class AccessPrincipal extends ExtensibleVariants {
  equals(other: AccessPrincipal): boolean; // Fallback variants always return false
}
class AnonymousAccessPrincipal extends AccessPrincipal {}
class OwnerAccessPrincipal extends AccessPrincipal {}

// Extensible interface: subclass with @variant("<author>:<package>:<name>") to define addressable permission targets.
abstract class AccessResource extends ExtensibleVariants {
  equals(other: AccessResource): boolean;
  parents(): readonly AccessResource[]; // Intrinsic structural parents (defaults to []); extended dynamically via AccessPolicyService.hooks.parents
}

class AccessScope {
  readonly resource: AccessResource; // Optional DI wrapper providing a Scope's default target AccessResource
  constructor(resource: AccessResource);
}

// Extensible interface: subclass with @variant("<author>:<package>:<name>") to define atomic, grouped, or parameterized access capabilities.
abstract class AccessCapability extends ExtensibleVariants {
  equals(other: AccessCapability): boolean;
  implies(required: AccessCapability): boolean;
}
class AllAccessCapabilities extends AccessCapability {
  override implies(required: AccessCapability): boolean;
}

interface AccessConstraintContext {
  readonly authority: AccessAuthority;
  readonly capability: AccessCapability;
  readonly resource: AccessResource | undefined;
  readonly distance: number; // 0 when matching anchor directly; > 0 when inherited along AccessResource parents
  readonly now: number;
}

// Extensible interface: monotonic AND restriction attached to an AccessGrant (unknown variants fail closed).
abstract class AccessConstraint extends ExtensibleVariants {
  verify(ctx: AccessConstraintContext): boolean; // Self-contained check (defaults to false until verified by hooks.constraint)
  covers(tighter: AccessConstraint): boolean; // Attenuation law: every constraint on issuer grant must cover at least one requested constraint
}
class ExpiresAtAccessConstraint extends AccessConstraint {
  readonly expiresAt: number; // verify: ctx.now < expiresAt; covers: tighter.expiresAt <= this.expiresAt
}
class SelfOnlyAccessConstraint extends AccessConstraint {} // verify: ctx.distance === 0; covers: tighter instanceof SelfOnlyAccessConstraint

class AccessGrant extends ExtensibleVariants {
  readonly path: readonly AccessResource[]; // [] = current root; [HarnessAccessResource(H1), SessionAccessResource(S1)] = S1 inside H1
  readonly capabilities: readonly AccessCapability[];
  readonly constraints?: readonly AccessConstraint[];
}

class AccessAuthority extends ExtensibleVariants {
  static full(principal: AccessPrincipal): AccessAuthority; // Grants [AllAccessCapabilities] at path: []
  static none(principal?: AccessPrincipal): AccessAuthority; // Grants [] (fail-closed; defaults principal to AnonymousAccessPrincipal)
  readonly principal: AccessPrincipal;
  readonly grants: readonly AccessGrant[];
  enterScope(scope: AccessResource): AccessAuthority; // Drops path: [] grants carrying SelfOnly/fallback; peels matching path[0]; drops non-matching path[0]
  active(): AccessAuthority | null; // Returns this when all grants are active, filtered AccessAuthority for active subset, or null when 0 grants are active
}

function hasActiveGrant(authority: AccessAuthority): boolean; // True iff at least one grant on authority is active
function nextAccessExpiry(grantsList: Iterable<readonly AccessGrant[]>): number | undefined; // Earliest future ExpiresAtAccessConstraint timestamp across grantsList

class AccessDeniedError extends Error {
  static is(error: unknown): error is AccessDeniedError;
  constructor(message?: string); // Prefixes "Forbidden: "
}

const transportAuthorityField: FieldKey<TransportMeta, AccessAuthority>;

type AccessGuard = (access: RequestAccess) => boolean; // Non-true return values fail closed with AccessDeniedError; unregistered routes require AllAccessCapabilities

interface RequestAccess {
  readonly authority: AccessAuthority; // Reactive read of transportAuthorityField from TransportMeta
  can(capability: AccessCapability, resource?: AccessResource): boolean;
  assert(capability: AccessCapability, resource?: AccessResource): void;
}

interface AccessConstraintCheck {
  readonly constraint: AccessConstraint;
  readonly ctx: AccessConstraintContext;
}

interface AccessPolicyHooks {
  readonly parents: HookSlot<AccessResource, readonly AccessResource[]>; // Terminal: (resource) => resource.parents()
  readonly constraint: HookSlot<AccessConstraintCheck, boolean>; // Terminal: ({ constraint, ctx }) => constraint.verify(ctx)
}

class AccessPolicyService {
  readonly hooks: AccessPolicyHooks;
  can(authority: AccessAuthority, capability: AccessCapability, resource?: AccessResource, now?: number): boolean;
  hasFullAccess(authority: AccessAuthority | null | undefined): boolean;
  covers(issuer: AccessAuthority, requested: readonly AccessGrant[], now?: number): boolean; // Multi-segment path > 1 reduces recursively via issuer.enterScope(path[0])
  forRequest(meta: TransportMeta, defaultResource?: MaybeRefOrGetter<AccessResource | undefined>): RequestAccess;
  useGuard(routes: string | readonly string[], guard: AccessGuard): void; // Binds guard and optionalInject(AccessScope)?.resource to (inject(ServerTransport), route) in current EffectScope
}

function useRequestAccess(): (meta: TransportMeta) => RequestAccess; // Binds optionalInject(AccessPolicyService) and optionalInject(AccessScope)?.resource in current setup
function useAccessGuard(routes: string | readonly string[], guard: AccessGuard): void; // Delegates to AccessPolicyService.useGuard when AccessPolicyService is provided

// @harness/access/contract
const AccessStateSyncContract: StateSyncContract<{
  authority: StateSyncValueEndpoint<ZodType<AccessAuthority>>;
}>;

// @harness/access/setups
function useTransportAccessMiddleware(): void; // Mounts unified Default-Deny middleware on ServerTransport.hooks.dispatch
function useAccessStateSyncHandlers(): void; // Registers policy.useGuard(AccessStateSyncContract.endpoints.authority.readRoute, () => true) and syncs connection authority

// @harness/access/ui
interface UiAccessServiceOptions {
  readonly initialAuthority?: MaybeRefOrGetter<AccessAuthority | undefined>; // 0-RTT authority seed before AccessStateSyncContract syncs
  readonly parent?: UiAccessService; // Parent UiAccessService whose authority is peeled via enterScope(optionalInject(AccessScope)?.resource)
}

class UiAccessService {
  constructor(options?: UiAccessServiceOptions);
  readonly authority: ComputedRef<AccessAuthority>; // Synced via AccessStateSyncContract in onServiceInit, falling back to parent/initialAuthority or AccessAuthority.none()
  can(capability: AccessCapability, resource?: AccessResource): boolean; // Wrapped in trackSetupDependency() for both Vue and @harness/di setup()
}
```
