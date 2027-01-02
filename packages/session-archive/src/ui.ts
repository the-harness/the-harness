// @unocss-include
import { brand } from "@harness/brand";
import { inject, optionalInject } from "@harness/di";
import { HookSlot } from "@harness/hooks";
import { RpcClientService } from "@harness/rpc";
import type { SessionId } from "@harness/session-manager/types";
import { UiSessionManagerService } from "@harness/session-manager/ui";
import type { TreeNode } from "@harness/ui-components-tree";
import { MenuAction, type MenuItem } from "@harness/ui-menu";
import { UiNotificationService } from "@harness/ui-notifications";
import { UiTabsService } from "@harness/ui-tabs";
import { ref, shallowRef, type Ref } from "vue";
import {
  SessionArchiveRpcContract,
  type ArchiveCursor,
  type ArchivedSessionItem,
} from "./types.ts";

export * from "./types.ts";

export interface SessionArchiveHooks {
  readonly archive: HookSlot<SessionId, void>;
}

export interface ArchivedSessionsState {
  readonly items: Ref<readonly ArchivedSessionItem[]>;
  readonly loading: Ref<boolean>;
  readonly synced: Ref<boolean>;
  readonly hasMore: Ref<boolean>;
  readonly reload: (query?: string) => Promise<void>;
  readonly loadMore: () => Promise<void>;
  readonly drop: (id: SessionId) => void;
}

export class UiSessionArchiveService {
  readonly hooks: SessionArchiveHooks = {
    archive: new HookSlot(),
  };

  private readonly rpc = inject(RpcClientService).use(SessionArchiveRpcContract);
  private readonly sessions = inject(UiSessionManagerService);
  private readonly notifications = optionalInject(UiNotificationService);
  private readonly tabs = optionalInject(UiTabsService);

  useArchived(): ArchivedSessionsState {
    const items = shallowRef<readonly ArchivedSessionItem[]>([]);
    const loading = ref(false);
    const synced = ref(false);
    const hasMore = ref(false);
    let nextCursor: ArchiveCursor | undefined;
    let activeQuery: string | undefined;
    let generation = 0;

    const fetchPage = async (replace: boolean): Promise<void> => {
      const currentGen = ++generation;
      loading.value = true;
      try {
        const page = await this.rpc.list({
          cursor: replace ? undefined : nextCursor,
          limit: 50,
          query: activeQuery,
        });
        if (currentGen !== generation) return;
        items.value = replace ? page.items : [...items.value, ...page.items];
        nextCursor = page.nextCursor;
        hasMore.value = page.hasMore;
        synced.value = true;
      } finally {
        if (currentGen === generation) {
          loading.value = false;
        }
      }
    };

    const reload = async (query?: string): Promise<void> => {
      activeQuery = query?.trim() || undefined;
      nextCursor = undefined;
      await fetchPage(true);
    };

    const loadMore = async (): Promise<void> => {
      if (!hasMore.value || loading.value) return;
      await fetchPage(false);
    };

    const drop = (id: SessionId): void => {
      items.value = items.value.filter((entry) => entry.id !== id);
    };

    void reload();

    return { items, loading, synced, hasMore, reload, loadMore, drop };
  }

  archive(id: SessionId): void {
    this.hooks.archive.run(id, () => {});
    if (this.sessions.activeId.value === id) {
      this.sessions.activeId.value = undefined;
    }
    void this.rpc.archive({ id }).catch((error: unknown) => console.error(error));
  }

  unarchive(id: SessionId): Promise<void> {
    return this.rpc.unarchive({ id });
  }

  buildMenuItems(
    node: TreeNode | undefined,
    base: readonly MenuItem[],
  ): readonly MenuItem[] {
    if (!node || node.id.startsWith("workspace:")) return base;
    return [
      ...base,
      MenuAction.create({
        id: "archive",
        label: "Archive conversation…",
        icon: "i-codicon-archive",
        run: async () => {
          if (this.notifications) {
            const choice = await this.notifications.showMessage({
              modal: true,
              severity: "warning",
              message: `Archive “${node.label}”?`,
              detail: "This conversation will be moved to Archived Conversations. Any active run will be stopped.",
              actions: ["Archive", "Cancel"],
              cancelAction: 1,
            });
            if (choice !== 0) return;
          }
          const sessionId = brand<SessionId>(node.id);
          if (this.tabs) {
            for (const tab of this.tabs.tabs.values()) {
              if (tab.descriptor.key === `chat:${sessionId}`) this.tabs.close(tab.tabId);
            }
          }
          this.archive(sessionId);
        },
      }),
    ];
  }
}
