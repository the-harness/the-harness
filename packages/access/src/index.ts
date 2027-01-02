import { inject, optionalInject } from "@harness/di";
import { HookSlot } from "@harness/hooks";
import { ServerTransport, TransportMeta, type TransportRequest } from "@harness/transport";
import { ExtensibleVariants, variant, type FieldKey } from "@harness/variants";
import { getCurrentScope, onScopeDispose, toValue, type MaybeRefOrGetter } from "reactivity";
import { z } from "zod";

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(",")}]`;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  const parts: string[] = [];
  for (const key of keys) {
    const entry = record[key];
    if (entry === undefined) continue;
    parts.push(`${JSON.stringify(key)}:${stableStringify(entry)}`);
  }
  return `{${parts.join(",")}}`;
}

function canonicalVariantKey(instance: ExtensibleVariants): string {
  return stableStringify(ExtensibleVariants.serialize(instance));
}

function stableVariantEquals(a: ExtensibleVariants, b: ExtensibleVariants): boolean {
  if (a === b) return !ExtensibleVariants.isFallback(a);
  if (ExtensibleVariants.isFallback(a) || ExtensibleVariants.isFallback(b)) return false;
  return canonicalVariantKey(a) === canonicalVariantKey(b);
}

// Extensible interface: subclass with @variant("<author>:<package>:<name>") to define pure caller identities.
@variant("core:access:principal")
export abstract class AccessPrincipal extends ExtensibleVariants {
  equals(other: AccessPrincipal): boolean {
    if (!(other instanceof AccessPrincipal)) return false;
    return stableVariantEquals(this, other);
  }
}

@variant("core:access:principal:anonymous")
export class AnonymousAccessPrincipal extends AccessPrincipal {}

@variant("core:access:principal:owner")
export class OwnerAccessPrincipal extends AccessPrincipal {}

// Extensible interface: subclass with @variant("<author>:<package>:<name>") to define addressable permission targets.
@variant("core:access:resource")
export abstract class AccessResource extends ExtensibleVariants {
  equals(other: AccessResource): boolean {
    if (!(other instanceof AccessResource)) return false;
    return stableVariantEquals(this, other);
  }

  parents(): readonly AccessResource[] {
    return [];
  }
}

export class AccessScope {

  constructor(readonly resource: AccessResource) {
  }
}

// Extensible interface: subclass with @variant("<author>:<package>:<name>") to define atomic, grouped, or parameterized access capabilities.
@variant("core:access:capability")
export abstract class AccessCapability extends ExtensibleVariants {
  equals(other: AccessCapability): boolean {
    if (!(other instanceof AccessCapability)) return false;
    return stableVariantEquals(this, other);
  }

  implies(required: AccessCapability): boolean {
    if (ExtensibleVariants.isFallback(this) || ExtensibleVariants.isFallback(required)) {
      return false;
    }
    return this.equals(required);
  }
}

@variant("core:access:capability:all")
export class AllAccessCapabilities extends AccessCapability {
  override implies(required: AccessCapability): boolean {
    if (ExtensibleVariants.isFallback(this) || ExtensibleVariants.isFallback(required)) {
      return false;
    }
    return required instanceof AccessCapability;
  }
}

export interface AccessConstraintContext {
  readonly authority: AccessAuthority;
  readonly capability: AccessCapability;
  readonly resource: AccessResource | undefined;
  readonly distance: number;
  readonly now: number;
}

// Extensible interface: monotonic AND restriction attached to an AccessGrant (unknown variants fail closed).
@variant("core:access:constraint")
export abstract class AccessConstraint extends ExtensibleVariants {
  verify(_ctx: AccessConstraintContext): boolean {
    return false;
  }

  covers(_tighter: AccessConstraint): boolean {
    return false;
  }
}

@variant("core:access:constraint:expires-at")
export class ExpiresAtAccessConstraint extends AccessConstraint.withFields({
  expiresAt: z.number(),
}) {

  override verify(ctx: AccessConstraintContext): boolean {
    if (ExtensibleVariants.isFallback(this)) return false;
    return Number.isFinite(this.expiresAt) && ctx.now < this.expiresAt;
  }

  override covers(tighter: AccessConstraint): boolean {
    if (ExtensibleVariants.isFallback(this) || ExtensibleVariants.isFallback(tighter)) {
      return false;
    }
    return (
      tighter instanceof ExpiresAtAccessConstraint &&
      Number.isFinite(this.expiresAt) &&
      Number.isFinite(tighter.expiresAt) &&
      tighter.expiresAt <= this.expiresAt
    );
  }
}

@variant("core:access:constraint:self-only")
export class SelfOnlyAccessConstraint extends AccessConstraint {
  override verify(ctx: AccessConstraintContext): boolean {
    if (ExtensibleVariants.isFallback(this)) return false;
    return ctx.distance === 0;
  }

  override covers(tighter: AccessConstraint): boolean {
    if (ExtensibleVariants.isFallback(this) || ExtensibleVariants.isFallback(tighter)) {
      return false;
    }
    return tighter instanceof SelfOnlyAccessConstraint;
  }
}

@variant("core:access:grant")
export class AccessGrant extends ExtensibleVariants.withFields({
  path: z.array(AccessResource.schema()).readonly(),
  capabilities: z.array(AccessCapability.schema()).readonly(),
  constraints: z.array(AccessConstraint.schema()).readonly().optional(),
}) {}

@variant("core:access:authority")
export class AccessAuthority extends ExtensibleVariants.withFields({
  principal: AccessPrincipal.schema(),
  grants: z.array(AccessGrant.schema()).readonly(),
}) {
  static full(principal: AccessPrincipal): AccessAuthority {
    return AccessAuthority.create({
      principal,
      grants: [
        AccessGrant.create({
          path: [],
          capabilities: [AllAccessCapabilities.create()],
        }),
      ],
    });
  }

  static none(principal: AccessPrincipal = AnonymousAccessPrincipal.create()): AccessAuthority {
    return AccessAuthority.create({
      principal,
      grants: [],
    });
  }

  enterScope(scope: AccessResource): AccessAuthority {
    if (ExtensibleVariants.isFallback(this) || ExtensibleVariants.isFallback(scope)) {
      return AccessAuthority.none(this.principal);
    }
    const nextGrants: AccessGrant[] = [];
    for (const grant of this.grants) {
      if (ExtensibleVariants.isFallback(grant)) continue;
      if (grant.path.some((seg) => ExtensibleVariants.isFallback(seg))) continue;
      const constraints = grant.constraints;
      if (constraints?.some((c) => ExtensibleVariants.isFallback(c))) continue;
      if (grant.path.length === 0) {
        if (constraints?.some((c) => c instanceof SelfOnlyAccessConstraint)) continue;
        nextGrants.push(grant);
      } else if (grant.path[0]!.equals(scope)) {
        nextGrants.push(
          AccessGrant.create({
            path: grant.path.slice(1),
            capabilities: grant.capabilities,
            ...(constraints !== undefined ? { constraints } : {}),
          }),
        );
      }
    }
    return AccessAuthority.create({
      principal: this.principal,
      grants: nextGrants,
    });
  }

  active(): AccessAuthority | null {
    if (ExtensibleVariants.isFallback(this)) return null;
    const now = Date.now();
    let activeGrants: AccessGrant[] | undefined;
    for (let i = 0; i < this.grants.length; i++) {
      const grant = this.grants[i]!;
      if (isGrantActiveForTimestamp(grant, now)) {
        activeGrants?.push(grant);
      } else if (activeGrants === undefined) {
        activeGrants = this.grants.slice(0, i);
      }
    }
    const resolved = activeGrants ?? this.grants;
    if (resolved.length === 0) return null;
    return activeGrants === undefined
      ? this
      : AccessAuthority.create({ principal: this.principal, grants: activeGrants });
  }
}

function isGrantConstraintActiveForTimestamp(
  constraint: AccessConstraint,
  now: number,
): boolean {
  if (ExtensibleVariants.isFallback(constraint)) return false;
  if (constraint instanceof ExpiresAtAccessConstraint) {
    return Number.isFinite(constraint.expiresAt) && now < constraint.expiresAt;
  }
  return true;
}

function isGrantActiveForTimestamp(grant: AccessGrant, now: number): boolean {
  if (ExtensibleVariants.isFallback(grant)) return false;
  if (!grant.capabilities.some((cap) => !ExtensibleVariants.isFallback(cap))) return false;
  if (grant.path.some((seg) => ExtensibleVariants.isFallback(seg))) return false;
  return (grant.constraints ?? []).every((c) => isGrantConstraintActiveForTimestamp(c, now));
}

export function hasActiveGrant(authority: AccessAuthority): boolean {
  return authority.active() !== null;
}

export function nextAccessExpiry(
  grantsList: Iterable<readonly AccessGrant[]>,
): number | undefined {
  const now = Date.now();
  let next: number | undefined;
  for (const grants of grantsList) {
    for (const grant of grants) {
      if (ExtensibleVariants.isFallback(grant)) continue;
      for (const constraint of grant.constraints ?? []) {
        if (
          constraint instanceof ExpiresAtAccessConstraint &&
          !ExtensibleVariants.isFallback(constraint) &&
          Number.isFinite(constraint.expiresAt) &&
          constraint.expiresAt > now &&
          (next === undefined || constraint.expiresAt < next)
        ) {
          next = constraint.expiresAt;
        }
      }
    }
  }
  return next;
}

export class AccessDeniedError extends Error {
  static is(error: unknown): error is AccessDeniedError {
    if (error instanceof AccessDeniedError) return true;
    return (
      error instanceof Error &&
      (error.name === "AccessDeniedError" || error.message.startsWith("Forbidden:"))
    );
  }

  constructor(message = "access denied") {
    super(message.startsWith("Forbidden:") ? message : `Forbidden: ${message}`);
    this.name = "AccessDeniedError";
  }
}

export const transportAuthorityField: FieldKey<TransportMeta, AccessAuthority> =
  TransportMeta.defineField("core:access:authority", AccessAuthority.schema());

export type AccessGuard = (access: RequestAccess) => boolean;

export interface RequestAccess {
  readonly authority: AccessAuthority;
  can(capability: AccessCapability, resource?: AccessResource): boolean;
  assert(capability: AccessCapability, resource?: AccessResource): void;
}

export interface AccessConstraintCheck {
  readonly constraint: AccessConstraint;
  readonly ctx: AccessConstraintContext;
}

export interface AccessPolicyHooks {
  readonly parents: HookSlot<AccessResource, readonly AccessResource[]>;
  readonly constraint: HookSlot<AccessConstraintCheck, boolean>;
}

interface GuardEntry {
  readonly guard: AccessGuard;
  readonly defaultResource: AccessResource | undefined;
}

interface AncestorAnchor {
  readonly resource: AccessResource | undefined;
  readonly distance: number;
}

const unrestrictedRequestAccess: RequestAccess = {
  get authority(): AccessAuthority {
    return AccessAuthority.full(OwnerAccessPrincipal.create());
  },
  can: () => true,
  assert: () => {},
};

// Scopes without AccessPolicyService (e.g. embedded ACP runtimes and unit fixtures) have no access middleware either.
export function useRequestAccess(): (meta: TransportMeta) => RequestAccess {
  const policy = optionalInject(AccessPolicyService);
  const resource = optionalInject(AccessScope)?.resource;
  if (policy === undefined) return () => unrestrictedRequestAccess;
  return (meta) => policy.forRequest(meta, resource);
}

export function useAccessGuard(routes: string | readonly string[], guard: AccessGuard): void {
  optionalInject(AccessPolicyService)?.useGuard(routes, guard);
}

export class AccessPolicyService {
  readonly hooks: AccessPolicyHooks = {
    parents: new HookSlot<AccessResource, readonly AccessResource[]>(),
    constraint: new HookSlot<AccessConstraintCheck, boolean>(),
  };

  private readonly guards = new WeakMap<ServerTransport, Map<string, GuardEntry>>();

  private resolveAnchors(target: AccessResource | undefined): readonly AncestorAnchor[] {
    if (target === undefined) {
      return [{ resource: undefined, distance: 0 }];
    }
    if (ExtensibleVariants.isFallback(target)) {
      return [];
    }
    const anchors: AncestorAnchor[] = [];
    const queue: Array<{ readonly resource: AccessResource; readonly distance: number }> = [
      { resource: target, distance: 0 },
    ];
    const visited = new Set<string>([canonicalVariantKey(target)]);
    let maxDistance = 0;

    while (queue.length > 0) {
      const current = queue.shift()!;
      anchors.push(current);
      if (current.distance > maxDistance) maxDistance = current.distance;
      const parents = this.hooks.parents.run(current.resource, (r) => r.parents());
      for (const parent of parents) {
        if (ExtensibleVariants.isFallback(parent)) continue;
        const key = canonicalVariantKey(parent);
        if (visited.has(key)) continue;
        visited.add(key);
        queue.push({ resource: parent, distance: current.distance + 1 });
      }
    }

    anchors.push({ resource: undefined, distance: maxDistance + 1 });
    return anchors;
  }

  private grantMatchesAnchor(grant: AccessGrant, anchor: AccessResource | undefined): boolean {
    if (anchor === undefined) {
      return grant.path.length === 0;
    }
    return grant.path.length === 1 && grant.path[0]!.equals(anchor);
  }

  private verifyConstraints(
    constraints: readonly AccessConstraint[] | undefined,
    ctx: AccessConstraintContext,
  ): boolean {
    if (!constraints || constraints.length === 0) return true;
    for (const constraint of constraints) {
      if (ExtensibleVariants.isFallback(constraint)) return false;
      const ok = this.hooks.constraint.run(
        { constraint, ctx },
        ({ constraint: c, ctx: cCtx }) => c.verify(cCtx),
      );
      if (ok !== true) return false;
    }
    return true;
  }

  can(
    authority: AccessAuthority,
    capability: AccessCapability,
    resource?: AccessResource,
    now: number = Date.now(),
  ): boolean {
    if (
      ExtensibleVariants.isFallback(authority) ||
      ExtensibleVariants.isFallback(capability) ||
      (resource !== undefined && ExtensibleVariants.isFallback(resource))
    ) {
      return false;
    }

    const anchors = this.resolveAnchors(resource);
    for (const { resource: anchor, distance } of anchors) {
      for (const grant of authority.grants) {
        if (ExtensibleVariants.isFallback(grant)) continue;
        if (!this.grantMatchesAnchor(grant, anchor)) continue;
        if (!grant.capabilities.some((cap) => !ExtensibleVariants.isFallback(cap) && cap.implies(capability))) {
          continue;
        }
        const ctx: AccessConstraintContext = {
          authority,
          capability,
          resource,
          distance,
          now,
        };
        if (this.verifyConstraints(grant.constraints, ctx)) {
          return true;
        }
      }
    }
    return false;
  }

  covers(
    issuer: AccessAuthority,
    requested: readonly AccessGrant[],
    now: number = Date.now(),
  ): boolean {
    if (ExtensibleVariants.isFallback(issuer)) return false;
    return requested.every((reqGrant) => this.coversSingleGrant(issuer, reqGrant, now));
  }

  private coversSingleGrant(
    issuer: AccessAuthority,
    reqGrant: AccessGrant,
    now: number,
  ): boolean {
    if (ExtensibleVariants.isFallback(reqGrant)) return false;
    if (reqGrant.path.some((seg) => ExtensibleVariants.isFallback(seg))) return false;
    if (reqGrant.capabilities.some((cap) => ExtensibleVariants.isFallback(cap))) return false;
    const reqConstraints = reqGrant.constraints ?? [];
    if (reqConstraints.some((c) => ExtensibleVariants.isFallback(c))) return false;

    if (reqGrant.path.length > 1) {
      const [head, ...rest] = reqGrant.path;
      return this.coversSingleGrant(
        issuer.enterScope(head!),
        AccessGrant.create({
          path: rest,
          capabilities: reqGrant.capabilities,
          ...(reqGrant.constraints !== undefined ? { constraints: reqGrant.constraints } : {}),
        }),
        now,
      );
    }

    const targetAnchor = reqGrant.path[0];
    const anchors = this.resolveAnchors(targetAnchor);

    const issuerGrantCoversAnchorAndConstraints = (
      issuerGrant: AccessGrant,
      distance: number,
    ): boolean => {
      if (ExtensibleVariants.isFallback(issuerGrant)) return false;
      if (issuerGrant.path.some((seg) => ExtensibleVariants.isFallback(seg))) return false;
      const issuerConstraints = issuerGrant.constraints ?? [];
      for (const c of issuerConstraints) {
        if (!isGrantConstraintActiveForTimestamp(c, now)) return false;
        if (distance > 0 && c instanceof SelfOnlyAccessConstraint) return false;
        if (!reqConstraints.some((reqC) => c.covers(reqC) === true)) return false;
      }
      return true;
    };

    if (reqGrant.capabilities.length === 0) {
      return anchors.some(({ resource: anchor, distance }) =>
        issuer.grants.some(
          (g) =>
            this.grantMatchesAnchor(g, anchor) &&
            g.capabilities.some((cap) => !ExtensibleVariants.isFallback(cap)) &&
            issuerGrantCoversAnchorAndConstraints(g, distance),
        ),
      );
    }

    return reqGrant.capabilities.every((reqCap) =>
      anchors.some(({ resource: anchor, distance }) =>
        issuer.grants.some(
          (g) =>
            this.grantMatchesAnchor(g, anchor) &&
            g.capabilities.some((cap) => !ExtensibleVariants.isFallback(cap) && cap.implies(reqCap)) &&
            issuerGrantCoversAnchorAndConstraints(g, distance),
        ),
      ),
    );
  }

  forRequest(
    meta: TransportMeta,
    defaultResource?: MaybeRefOrGetter<AccessResource | undefined>,
  ): RequestAccess {
    const getAuthority = (): AccessAuthority =>
      meta.get(transportAuthorityField) ?? AccessAuthority.none();
    const can = (capability: AccessCapability, resource?: AccessResource): boolean =>
      this.can(getAuthority(), capability, resource ?? toValue(defaultResource));
    return {
      get authority(): AccessAuthority {
        return getAuthority();
      },
      can,
      assert(capability: AccessCapability, resource?: AccessResource): void {
        if (!can(capability, resource)) {
          throw new AccessDeniedError("insufficient permissions");
        }
      },
    };
  }

  useGuard(routes: string | readonly string[], guard: AccessGuard): void {
    if (!getCurrentScope()?.active) {
      throw new Error("AccessPolicyService.useGuard() requires an active EffectScope");
    }
    const transport = inject(ServerTransport);
    const defaultResource = optionalInject(AccessScope)?.resource;
    const routeList = typeof routes === "string" ? [routes] : routes;

    let map = this.guards.get(transport);
    if (!map) {
      map = new Map();
      this.guards.set(transport, map);
    }
    const entry: GuardEntry = { guard, defaultResource };
    for (const route of routeList) {
      map.set(route, entry);
    }
    onScopeDispose(() => {
      const currentMap = this.guards.get(transport);
      if (!currentMap) return;
      for (const route of routeList) {
        if (currentMap.get(route) === entry) {
          currentMap.delete(route);
        }
      }
    });
  }

  hasFullAccess(authority: AccessAuthority | null | undefined): boolean {
    return authority != null && this.can(authority, AllAccessCapabilities.create());
  }

  /** @internal */
  evaluateTransportRequest(req: TransportRequest): boolean {
    const entry = this.guards.get(req.transport)?.get(req.route);
    if (!entry) {
      const authority = req.meta.get(transportAuthorityField) ?? AccessAuthority.none();
      return this.hasFullAccess(authority);
    }
    const access = this.forRequest(req.meta, entry.defaultResource);
    return entry.guard(access) === true;
  }
}
