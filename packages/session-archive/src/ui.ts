// @unocss-include
import { inject, optionalInject } from "@harness/di";
import { HookSlot } from "@harness/hooks";
import { RpcClientService } from "@harness/rpc";
import { UiSessionDigestService } from "@harness/session-digest/ui";
import { UiSessionManagerService } from "@harness/session-manager/ui";
import { UiSessionTitleService } from "@harness/session-title/ui";
import { StateSyncClientService } from "@harness/state-sync";
import type { TreeNode } from "@harness/ui-components-tree";
import { MenuAction, type MenuItem } from "@harness/ui-menu";
import { UiNotificationService } from "@harness/ui-notifications";
import { UiTabsService } from "@harness/ui-tabs";
import { computed, type ComputedRef } from "vue";
import {
  SessionArchiveRpcContract,
  SessionArchiveStateSyncContract,
  type ArchivedSessionRecord,
  type ArchivedSessionView,
} from "./types.ts";

export * from "./types.ts";

function collectTreeIds(root: { readonly id: string; readonly children?: readonly any[] }): string[] {
  const ids = [root.id];
  for (const child of root.children ?? []) {
    ids.push(...collectTreeIds(child));
  }
  return ids;
}

export interface SessionArchiveHooks {
  readonly archive: HookSlot<string, void>;
}

export interface ArchivedSessionsState {
  readonly items: ComputedRef<readonly ArchivedSessionView[]>;
  readonly synced: ComputedRef<boolean>;
}

export class UiSessionArchiveService {
  readonly hooks: SessionArchiveHooks = {
    archive: new HookSlot(),
  };

  private readonly stateSync = inject(StateSyncClientService);
  private readonly rpc = inject(RpcClientService).use(SessionArchiveRpcContract);
  private readonly sessions = inject(UiSessionManagerService);
  private readonly digests = inject(UiSessionDigestService);
  private readonly titles = inject(UiSessionTitleService);
  private readonly notifications = optionalInject(UiNotificationService);
  private readonly tabs = optionalInject(UiTabsService);

  useArchived(): ArchivedSessionsState {
    const sync = this.stateSync.use(SessionArchiveStateSyncContract);
    return {
      items: computed(() => sync.items.items.map((entry) => this.toView(entry))),
      synced: computed(() => sync.items.synced),
    };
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

  unarchive(id: string): Promise<void> {
    return this.rpc.unarchive({ id });
  }

  remove(id: string): Promise<void> {
    return this.rpc.remove({ id });
  }

  buildMenuItems(
    node: TreeNode | undefined,
    base: readonly MenuItem[],
  ): readonly MenuItem[] {
    if (!node || node.id.startsWith("workspace:")) return base;
    return [
      ...base,
      new MenuAction({
        id: "archive",
        label: "Archive conversation…",
        icon: "i-codicon-archive",
        run: async () => {
          if (this.notifications) {
            const hasChildren = Boolean(node.children?.length);
            const detail = hasChildren
              ? "This conversation and its child conversations will be moved to Archived Conversations. Any active run will be stopped."
              : "This conversation will be moved to Archived Conversations. Any active run will be stopped.";
            const choice = await this.notifications.showMessage({
              modal: true,
              severity: "warning",
              message: `Archive “${node.label}”?`,
              detail,
              actions: ["Archive", "Cancel"],
              cancelAction: 1,
            });
            if (choice !== 0) return;
          }
          if (this.tabs) {
            const keys = new Set(collectTreeIds(node).map((id) => `chat:${id}`));
            for (const tab of this.tabs.tabs.values()) {
              if (keys.has(tab.descriptor.key)) this.tabs.close(tab.tabId);
            }
          }
          this.archive(node.id);
        },
      }),
    ];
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

  private toView(record: ArchivedSessionRecord): ArchivedSessionView {
    return {
      session: {
        id: record.id,
        workspaceId: this.digests.workspaceId(record.id),
        parentId: record.parentId,
        title: this.titles.title(record.id),
        createdAt: this.digests.createdAt(record.id),
        updatedAt: this.digests.updatedAt(record.id),
      },
      archivedAt: record.archivedAt,
    };
  }
}
