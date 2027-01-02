import {
  AccessPolicyService,
  AnonymousAccessPrincipal,
  type AccessPrincipal,
  type AccessResource,
} from "@harness/access";
import { brand } from "@harness/brand";
import { defineSetup, inject, optionalInject } from "@harness/di";
import { HookSlot } from "@harness/hooks";
import { RpcClientService } from "@harness/rpc";
import {
  SessionAccessResource,
  SessionCreatorAccessConstraint,
} from "@harness/session-manager/access";
import type { SessionId } from "@harness/session-manager/types";
import { UiSessionManagerService } from "@harness/session-manager/ui";
import { StateSyncClientService } from "@harness/state-sync";
import { ExtensibleVariants } from "@harness/variants";
import { WorkspaceAccessResource } from "@harness/workspace-catalog/access";
import type { WorkspaceId } from "@harness/workspace-catalog/types";
import { computed, shallowReactive, watch, type ComputedRef } from "vue";
import { sessionCreatorPrincipalField } from "./access.ts";
import { SessionDigestRpcContract, SessionDigestStateSyncContract } from "./contract.ts";
import {
  SessionDigest,
  SessionOriginField,
  sessionCreatedAtField,
  sessionParentIdField,
  sessionUpdatedAtField,
  sessionWorkspaceIdField,
} from "./types.ts";

export { SessionDigestRpcContract, SessionDigestStateSyncContract } from "./contract.ts";
export {
  SessionDigest,
  SessionOriginField,
  sessionCreatedAtField,
  sessionParentIdField,
  sessionUpdatedAtField,
  sessionWorkspaceIdField,
} from "./types.ts";

/** Extensible interface: label hook for deriving a fallback label from a session digest. */
export interface UiSessionDigestHooks {
  readonly label: HookSlot<SessionDigest, string | undefined>;
}

export class UiSessionDigestService {
  readonly synced: ComputedRef<boolean>;
  readonly hooks: UiSessionDigestHooks = {
    label: new HookSlot(),
  };

  private readonly digestsSync = optionalInject(StateSyncClientService)?.use(
    SessionDigestStateSyncContract,
  );
  private readonly digestRpc = optionalInject(RpcClientService)?.use(SessionDigestRpcContract);
  private readonly sessionManager = optionalInject(UiSessionManagerService);
  private readonly pending = shallowReactive(new Map<SessionId, SessionDigest>());
  private readonly loaded = shallowReactive(new Map<SessionId, Record<string, unknown>>());
  private readonly digestCache = new Map<
    SessionId,
    { readonly raw: Readonly<Record<string, unknown>> | undefined; readonly digest: SessionDigest }
  >();

  constructor() {
    this.synced = computed(() => this.digestsSync?.digests.synced ?? true);

    if (this.digestsSync) {
      watch(
        () => [...this.pending.keys()].filter((id) => this.digestsSync!.digests.items.has(id)),
        (syncedPending) => {
          for (const id of syncedPending) this.pending.delete(id);
        },
        { flush: "sync" },
      );
    }

    this.sessionManager?.hooks.remove.use((id, next) => {
      this.pending.delete(id);
      this.loaded.delete(id);
      this.digestCache.delete(id);
      return next(id);
    });
  }

  get(id: SessionId): SessionDigest {
    const raw = this.digestsSync?.digests.items.get(id) ?? this.loaded.get(id);
    if (raw !== undefined) {
      const cached = this.digestCache.get(id);
      if (cached !== undefined && cached.raw === raw) return cached.digest;
      const digest = SessionDigest.deserialize(raw);
      this.digestCache.set(id, { raw, digest });
      return digest;
    }
    const pending = this.pending.get(id);
    if (pending !== undefined) return pending;
    const cached = this.digestCache.get(id);
    if (cached !== undefined && cached.raw === undefined) return cached.digest;
    const digest = SessionDigest.deserialize(undefined);
    this.digestCache.set(id, { raw: undefined, digest });
    return digest;
  }

  async ensure(ids: readonly SessionId[]): Promise<void> {
    if (!this.digestRpc) return;
    const missing = ids.filter(
      (id) =>
        !this.digestsSync?.digests.items.has(id) &&
        !this.loaded.has(id) &&
        !this.pending.has(id),
    );
    if (missing.length === 0) return;
    const rawMap = await this.digestRpc.load({ ids: missing });
    for (const [id, raw] of Object.entries(rawMap)) {
      this.loaded.set(brand<SessionId>(id), raw);
    }
  }

  workspaceId(id: SessionId): WorkspaceId {
    return this.get(id).get(sessionWorkspaceIdField) || brand<WorkspaceId>("default");
  }

  parentId(id: SessionId): SessionId | undefined {
    return this.get(id).get(sessionParentIdField);
  }

  createdAt(id: SessionId): number {
    return this.get(id).get(sessionCreatedAtField) ?? 0;
  }

  updatedAt(id: SessionId): number {
    return this.get(id).get(sessionUpdatedAtField) ?? this.createdAt(id);
  }

  label(id: SessionId): string | undefined {
    return this.hooks.label.run(this.get(id), () => undefined);
  }

  init(id: SessionId, workspaceId: WorkspaceId): Promise<void> {
    const now = Date.now();
    const digest = new SessionDigest();
    digest.set(sessionWorkspaceIdField, workspaceId);
    digest.set(sessionCreatedAtField, now);
    digest.set(sessionUpdatedAtField, now);
    this.pending.set(id, digest);
    const request = this.digestRpc?.init({ id, workspaceId }) ?? Promise.resolve();
    return request.catch((error: unknown) => {
      this.pending.delete(id);
      throw error;
    });
  }
}

export const useUiSessionAccessHooks = defineSetup(() => {
  const policy = inject(AccessPolicyService);
  const digests = optionalInject(UiSessionDigestService);

  const readDigest = (id: SessionId): SessionDigest | undefined => digests?.get(id);

  policy.hooks.parents.use((resource, next) => {
    const base = next();
    if (!(resource instanceof SessionAccessResource) || ExtensibleVariants.isFallback(resource)) {
      return base;
    }
    const digest = readDigest(resource.sessionId);
    const extra: AccessResource[] = [];
    const workspaceId = digest?.get(sessionWorkspaceIdField);
    if (workspaceId !== undefined) {
      extra.push(WorkspaceAccessResource.create({ workspaceId }));
    }
    const parentId = digest?.get(sessionParentIdField);
    const origin = digest?.get(SessionOriginField);
    if (parentId !== undefined && origin?.inheritsParentAccess() === true) {
      extra.push(SessionAccessResource.create({ sessionId: parentId }));
    }
    return extra.length > 0 ? [...base, ...extra] : base;
  });

  policy.hooks.constraint.use((check, next) => {
    if (!(check.constraint instanceof SessionCreatorAccessConstraint)) {
      return next();
    }
    if (ExtensibleVariants.isFallback(check.constraint)) {
      return false;
    }
    const caller = check.ctx.authority.principal;
    if (caller instanceof AnonymousAccessPrincipal || ExtensibleVariants.isFallback(caller)) {
      return false;
    }
    const target = check.ctx.resource;
    if (!(target instanceof SessionAccessResource) || ExtensibleVariants.isFallback(target)) {
      return false;
    }

    let curId: SessionId | undefined = target.sessionId;
    const visited = new Set<SessionId>();
    let creator: AccessPrincipal | undefined;
    while (curId !== undefined && !visited.has(curId)) {
      visited.add(curId);
      const digest = readDigest(curId);
      creator = digest?.get(sessionCreatorPrincipalField);
      if (creator !== undefined) break;
      const origin = digest?.get(SessionOriginField);
      if (origin?.inheritsParentAccess() !== true) break;
      curId = digest?.get(sessionParentIdField);
    }

    return (
      creator !== undefined && !ExtensibleVariants.isFallback(creator) && caller.equals(creator)
    );
  });
});
