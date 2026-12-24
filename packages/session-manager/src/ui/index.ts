import { brand } from "@harness/brand";
import { brandedSchema } from "@harness/brand/zod";
import { optionalInject } from "@harness/di";
import { HookSlot } from "@harness/hooks";
import { RpcClientService } from "@harness/rpc";
import { StateSyncClientService } from "@harness/state-sync";
import { UiKeybindingsService } from "@harness/ui-keybindings";
import { UiNotificationService } from "@harness/ui-notifications";
import { TabWithSeedSync, UiStorageService } from "@harness/ui-storage";
import { computed, nextTick, reactive, shallowReactive, watch, type ComputedRef, type Ref } from "vue";
import { z } from "zod";
import { SessionsRpcContract, SessionsStateSyncContract } from "../contract.ts";
import type { SessionId, SessionInfo } from "../types.ts";
import { createSessionMenu } from "./menus.ts";

export { SessionsRpcContract, SessionsStateSyncContract } from "../contract.ts";
export type { SessionId, SessionInfo } from "../types.ts";
export type { SessionMenuContext } from "./menus.ts";

/** Extensible interface: open, open-in-tab, and remove hooks for sessions. */
export interface UiSessionManagerHooks {
  readonly open: HookSlot<SessionId, boolean | void>;
  readonly openTab: HookSlot<SessionId, boolean | void>;
  readonly remove: HookSlot<SessionId, void>;
}

export interface UiSessionCreateOptions {
  readonly id?: SessionId;
  readonly parentId?: SessionId;
  readonly draft?: true;
  readonly activate?: boolean;
}

export class UiSessionManagerService {
  readonly shortcuts = optionalInject(UiKeybindingsService)?.use(
    "sessions",
    {
      rename: { label: "Rename", key: "F2" },
    },
    { category: "Sessions" },
  );
  readonly menu = createSessionMenu(this.shortcuts);
  readonly activeId: Ref<SessionId | "">;
  readonly sessions: ComputedRef<readonly SessionInfo[]>;
  readonly synced: ComputedRef<boolean>;
  readonly topLevel: ComputedRef<readonly SessionInfo[]>;
  readonly current: ComputedRef<SessionInfo | undefined>;
  readonly hooks: UiSessionManagerHooks = {
    open: new HookSlot(),
    openTab: new HookSlot(),
    remove: new HookSlot(),
  };

  private readonly storage = optionalInject(UiStorageService);
  private readonly notifications = optionalInject(UiNotificationService);
  private readonly sessionsSync = optionalInject(StateSyncClientService)?.use(
    SessionsStateSyncContract,
  );
  private readonly sessionsRpc = optionalInject(RpcClientService)?.use(SessionsRpcContract);
  private readonly creating = shallowReactive(new Map<SessionId, Promise<void>>());
  private readonly pending = shallowReactive(new Map<SessionId, SessionInfo>());
  private readonly local = this.storage
    ? this.storage.use(
        "core:ui-sessions:local",
        {
          activeId: z.union([brandedSchema<SessionId>(z.string()), z.literal("")]).default(""),
        },
        new TabWithSeedSync(),
      )
    : reactive<{ activeId: SessionId | "" }>({ activeId: "" });

  constructor() {
    this.synced = computed(() => this.sessionsSync?.items.synced ?? true);

    this.activeId = computed({
      get: () => {
        const preferred = this.local.activeId;
        if (!this.synced.value || (preferred !== "" && this.creating.has(preferred))) {
          return preferred;
        }
        return this.current.value?.id ?? "";
      },
      set: (id) => {
        this.local.activeId = id;
      },
    });

    watch(
      () =>
        this.sessionsSync?.items.synced
          ? this.sessionsSync.items.items.map((item) => item.id)
          : undefined,
      (items, previous) => {
        if (items === undefined) return;
        const ids = new Set(items);
        for (const id of this.pending.keys()) {
          if (ids.has(id)) this.pending.delete(id);
        }
        for (const id of previous ?? []) {
          if (!ids.has(id)) this.hooks.remove.run(id, () => this.releaseSessionState(id));
        }
      },
      { flush: "sync" },
    );

    this.sessions = computed(() => {
      const syncedItems = this.sessionsSync?.items.items ?? [];
      const syncedIds = new Set(syncedItems.map((item) => item.id));
      const pendingItems = [...this.pending.values()].filter((item) => !syncedIds.has(item.id));
      return pendingItems.length ? [...pendingItems, ...syncedItems] : syncedItems;
    });

    this.topLevel = computed(() =>
      this.sessions.value.filter((item) => item.parentId === undefined),
    );

    this.current = computed(() => {
      const preferred = this.local.activeId;
      const active = this.sessions.value.find((item) => item.id === preferred);
      if (active) return active;
      return this.topLevel.value[0];
    });
  }

  create(options?: UiSessionCreateOptions): SessionId {
    const id = options?.id ?? brand<SessionId>(crypto.randomUUID());
    const info: SessionInfo = {
      id,
      ...(options?.parentId !== undefined ? { parentId: options.parentId } : {}),
      ...(options?.draft !== undefined ? { draft: options.draft } : {}),
    };
    this.pending.set(id, info);
    const created = (
      this.sessionsRpc?.create({
        id,
        ...(options?.parentId !== undefined ? { parentId: options.parentId } : {}),
        ...(options?.draft !== undefined ? { draft: options.draft } : {}),
      }) ?? Promise.resolve()
    )
      .then(() => undefined)
      .catch((error: unknown) => {
        this.pending.delete(id);
        this.notifications?.error("Could not create conversation", {
          detail: error instanceof Error ? error.message : undefined,
        });
        console.error(error);
      })
      .finally(() => this.creating.delete(id));
    this.creating.set(id, created);
    if (options?.activate !== false) {
      this.local.activeId = id;
    }
    return id;
  }

  waitCreated(id: SessionId): Promise<void> {
    return this.creating.get(id) ?? Promise.resolve();
  }

  whenCurrent(id: SessionId, callback: () => void): void {
    if (this.activeId.value !== id) return;
    if (this.current.value?.id === id) {
      void nextTick(callback);
      return;
    }
    const stop = watch(
      () => this.local.activeId !== id || this.current.value?.id === id,
      (settled) => {
        if (!settled) return;
        stop();
        if (this.current.value?.id === id) callback();
      },
      { flush: "post" },
    );
  }

  async undraft(id: SessionId): Promise<void> {
    await this.waitCreated(id);
    await this.sessionsRpc?.undraft({ id });
  }

  open(id: SessionId): void {
    this.hooks.open.run(id, (sessionId) => {
      this.activeId.value = sessionId;
    });
  }

  openTab(id: SessionId): void {
    this.hooks.openTab.run(id);
  }

  remove(id: SessionId): void {
    this.hooks.remove.run(id, () => {
      this.forget(id);
      if (this.local.activeId === id) this.local.activeId = this.remaining([id])[0]?.id ?? "";
    });
  }

  removeMany(ids: readonly SessionId[]): void {
    for (const id of ids) {
      this.hooks.remove.run(id, () => this.forget(id));
    }
    const remaining = this.remaining(ids);
    if (!remaining.some((item) => item.id === this.local.activeId)) {
      this.local.activeId = remaining[0]?.id ?? "";
    }
  }

  private forget(id: SessionId): void {
    this.pending.delete(id);
    if (!(this.sessionsSync?.items.items ?? []).some((item) => item.id === id)) {
      this.releaseSessionState(id);
    }
    void this.afterCreate(id, () => this.sessionsRpc?.remove({ id }) ?? Promise.resolve());
  }

  private releaseSessionState(id: SessionId): void {
    this.storage?.scope("session", id).clear();
  }

  private remaining(removed: readonly SessionId[]): readonly SessionInfo[] {
    return (this.sessionsSync?.items.items ?? []).filter((item) => !removed.includes(item.id));
  }

  private async afterCreate(id: SessionId, call: () => Promise<void>): Promise<void> {
    await this.waitCreated(id);
    await call().catch((error: unknown) => console.error(error));
  }
}
