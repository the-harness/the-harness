import { brand } from "@harness/brand";
import { optionalInject } from "@harness/di";
import { RpcClientService } from "@harness/rpc";
import type { SessionId } from "@harness/session-manager/types";
import { UiSessionManagerService } from "@harness/session-manager/ui";
import { StateSyncClientService } from "@harness/state-sync";
import type { WorkspaceId } from "@harness/workspace-catalog/types";
import { computed, shallowReactive, watch, type ComputedRef } from "vue";
import { SessionDraftRpcContract, SessionDraftStateSyncContract } from "./contract.ts";

export { SessionDraftRpcContract, SessionDraftStateSyncContract } from "./contract.ts";

export class UiSessionDraftService {
  readonly synced: ComputedRef<boolean>;
  readonly drafts: ComputedRef<ReadonlyMap<SessionId, WorkspaceId | undefined>>;

  private readonly sync = optionalInject(StateSyncClientService)?.use(
    SessionDraftStateSyncContract,
  );
  private readonly rpc = optionalInject(RpcClientService)?.use(SessionDraftRpcContract);
  private readonly sessions = optionalInject(UiSessionManagerService);
  private readonly pending = shallowReactive(new Map<SessionId, WorkspaceId | undefined>());

  constructor() {
    this.synced = computed(() => this.sync?.drafts.synced ?? true);

    if (this.sync) {
      watch(
        () => [...this.pending.keys()].filter((id) => this.sync!.drafts.items.has(id)),
        (syncedIds) => {
          for (const id of syncedIds) this.pending.delete(id);
        },
        { flush: "sync" },
      );
    }

    this.sessions?.hooks.remove.use((id, next) => {
      this.pending.delete(id);
      return next(id);
    });

    this.drafts = computed(() => {
      const merged = new Map<SessionId, WorkspaceId | undefined>();
      for (const [id, ws] of this.pending) {
        merged.set(id, ws);
      }
      if (this.sync) {
        for (const [id, ws] of this.sync.drafts.items) {
          merged.set(brand<SessionId>(id), ws ?? undefined);
        }
      }
      return merged;
    });
  }

  isDraft(id: SessionId): boolean {
    return this.drafts.value.has(id);
  }

  findByWorkspace(workspaceId: WorkspaceId): SessionId | undefined {
    for (const [id, ws] of this.drafts.value) {
      if (ws === workspaceId) return id;
    }
    return undefined;
  }

  async mark(id: SessionId, workspaceId?: WorkspaceId): Promise<void> {
    this.pending.set(id, workspaceId);
    try {
      await this.rpc?.mark({ id, workspaceId });
    } catch (error) {
      this.pending.delete(id);
      throw error;
    }
  }

  async undraft(id: SessionId): Promise<void> {
    await this.sessions?.waitCreated(id);
    this.pending.delete(id);
    await this.rpc?.undraft({ id });
  }
}
