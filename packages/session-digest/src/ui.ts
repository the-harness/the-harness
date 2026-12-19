import { brand } from "@harness/brand";
import { optionalInject } from "@harness/di";
import { HookSlot } from "@harness/hooks";
import { RpcClientService } from "@harness/rpc";
import type { SessionId } from "@harness/session-manager/types";
import { UiSessionManagerService } from "@harness/session-manager/ui";
import { StateSyncClientService } from "@harness/state-sync";
import type { WorkspaceId } from "@harness/workspace-catalog/types";
import { computed, shallowReactive, watch, type ComputedRef } from "vue";
import { SessionDigestRpcContract, SessionDigestStateSyncContract } from "./contract.ts";
import {
  SessionDigest,
  sessionCreatedAtField,
  sessionUpdatedAtField,
  sessionWorkspaceIdField,
} from "./types.ts";

export { SessionDigestRpcContract, SessionDigestStateSyncContract } from "./contract.ts";
export {
  SessionDigest,
  SessionOriginField,
  sessionCreatedAtField,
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
      this.digestCache.delete(id);
      return next(id);
    });
  }

  get(id: SessionId): SessionDigest {
    const raw = this.digestsSync?.digests.items.get(id);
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

  workspaceId(id: SessionId): WorkspaceId {
    return this.get(id).get(sessionWorkspaceIdField) || brand<WorkspaceId>("default");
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
