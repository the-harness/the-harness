import { inject } from "@harness/di";
import { HookSlot } from "@harness/hooks";
import { RpcClientService } from "@harness/rpc";
import { SessionMeta } from "@harness/session-catalog/types";
import { StateSyncClientService } from "@harness/state-sync";
import { UiSessionsService } from "@harness/ui-sessions";
import { computed, type ComputedRef } from "vue";
import {
  SessionArchiveRpcContract,
  SessionArchiveStateSyncContract,
  type ArchivedSession,
  type ArchivedSessionView,
} from "./types.ts";

export * from "./types.ts";

export interface SessionArchiveHooks {
  readonly archive: HookSlot<string, void>;
}

export class UiSessionArchiveService {
  readonly hooks: SessionArchiveHooks = {
    archive: new HookSlot<string, void>(),
  };

  private readonly stateSync = inject(StateSyncClientService);
  private readonly rpc = inject(RpcClientService).use(SessionArchiveRpcContract);
  private readonly sessions = inject(UiSessionsService);

  // Subscribes to archived sessions only for the caller's active EffectScope.
  useArchived(): ComputedRef<readonly ArchivedSessionView[]> {
    const sync = this.stateSync.use(SessionArchiveStateSyncContract);
    return computed(() => sync.items.items.map((entry) => this.toView(entry)));
  }

  archive(id: string): void {
    const affected = this.collectSubtreeIds(id);
    for (const targetId of affected) {
      this.hooks.archive.run(targetId, () => {});
    }
    if (affected.includes(this.sessions.activeId.value)) {
      const remaining = this.sessions.sessions.value.filter((item) => !affected.includes(item.id));
      this.sessions.activeId.value = remaining[0]?.id ?? "";
    }
    void this.rpc.archive({ id }).catch((error: unknown) => console.error(error));
  }

  unarchive(id: string): void {
    void this.rpc.unarchive({ id }).catch((error: unknown) => console.error(error));
  }

  remove(id: string): void {
    void this.rpc.remove({ id }).catch((error: unknown) => console.error(error));
  }

  private collectSubtreeIds(rootId: string): string[] {
    const ids: string[] = [];
    const queue = [rootId];
    const visited = new Set<string>();
    while (queue.length > 0) {
      const id = queue.shift()!;
      if (visited.has(id)) continue;
      visited.add(id);
      ids.push(id);
      for (const item of this.sessions.sessions.value) {
        if (item.parentId === id) queue.push(item.id);
      }
    }
    return ids;
  }

  private toView({ summary, archivedAt }: ArchivedSession): ArchivedSessionView {
    const meta = SessionMeta.deserialize(summary.meta);
    const label = this.sessions.hooks.label.run(meta, () => undefined);
    return {
      session: {
        id: summary.id,
        workspaceId: summary.workspaceId || "default",
        parentId: summary.parentId,
        title: summary.title ?? label ?? "New conversation",
        label,
        createdAt: summary.createdAt,
        updatedAt: summary.updatedAt,
        pinnedAt: summary.pinnedAt,
        modelId: summary.modelId,
        presetId: summary.presetId,
        draft: summary.draft,
        meta,
      },
      archivedAt,
    };
  }
}
