import { inject, optionalInject } from "@harness/di";
import { HookSlot } from "@harness/hooks";
import { UiKeybindingsService } from "@harness/ui-keybindings";
import { RpcClientService } from "@harness/rpc";
import { StateSyncClientService } from "@harness/state-sync";
import { UiStorageService } from "@harness/ui-storage";
import { ExtensibleFields } from "@harness/variants";
import { computed, nextTick, shallowReactive, watch, type ComputedRef, type Ref } from "vue";
import { z } from "zod";
import {
  SessionMeta,
  SessionsRpcContract,
  SessionsStateSyncContract,
  type SessionSummary,
  type SessionView,
} from "./types.ts";
import { createSessionMenu } from "./menus.ts";

export type { SessionMenuContext } from "./menus.ts";

// Extensible hooks for labeling, opening and removing conversations.
export interface UiSessionsHooks {
  readonly label: HookSlot<SessionMeta, string | undefined>;
  readonly open: HookSlot<SessionView, void>;
  readonly remove: HookSlot<string, void>;
}

export class UiSessionsService {
  readonly shortcuts = optionalInject(UiKeybindingsService)?.use(
    "sessions",
    {
      rename: { label: "Rename", key: "F2" },
    },
    { category: "Sessions" },
  );
  readonly menu = createSessionMenu(this.shortcuts);
  readonly activeId: Ref<string>;
  readonly sessions: ComputedRef<readonly SessionView[]>;
  readonly synced: ComputedRef<boolean>;
  readonly topLevel: ComputedRef<readonly SessionView[]>;
  readonly current: ComputedRef<SessionView | undefined>;
  readonly hooks: UiSessionsHooks = {
    label: new HookSlot<SessionMeta, string | undefined>(),
    open: new HookSlot<SessionView, void>(),
    remove: new HookSlot<string, void>(),
  };

  private readonly storage = inject(UiStorageService);
  private readonly sessionsSync = inject(StateSyncClientService).use(SessionsStateSyncContract);
  private readonly sessionsRpc = inject(RpcClientService).use(SessionsRpcContract);
  // Sessions created here whose catalog entry is still on its way back.
  private readonly creating = shallowReactive(new Map<string, Promise<void>>());
  private readonly creatingDraftByWorkspace = new Map<string, string>();
  private readonly pending = shallowReactive(new Map<string, SessionView>());
  private readonly local = this.storage.use("core:ui-sessions:local", {
    activeId: z.string().default(""),
  });
  private readonly metaCache = new Map<
    string,
    { readonly raw: SessionSummary["meta"]; readonly meta: SessionMeta }
  >();

  constructor() {
    // A preferred session removed elsewhere falls back to the current one once the catalog is synced.
    this.activeId = computed({
      get: () => {
        const preferred = this.local.activeId;
        if (!this.sessionsSync.items.synced || this.creating.has(preferred)) return preferred;
        return this.current.value?.id ?? "";
      },
      set: (id) => {
        this.local.activeId = id;
      },
    });

    this.synced = computed(() => this.sessionsSync.items.synced);
    watch(
      () => this.sessionsSync.items.items,
      (items) => {
        if (this.pending.size === 0) return;
        const ids = new Set(items.map((item) => item.id));
        for (const id of this.pending.keys()) {
          if (ids.has(id)) this.pending.delete(id);
        }
      },
    );
    this.sessions = computed(() => {
      const syncedItems = this.sessionsSync.items.items;
      const syncedIds = new Set(syncedItems.map((item) => item.id));
      const pendingItems = [...this.pending.values()].filter((item) => !syncedIds.has(item.id));
      const resolved = syncedItems.map((summary) => {
        const meta = this.resolveMeta(summary);
        const label = this.hooks.label.run(meta, () => undefined);
        return {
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
        };
      });
      return pendingItems.length ? [...pendingItems, ...resolved] : resolved;
    });

    this.topLevel = computed(() => this.sessions.value.filter((item) => item.parentId === undefined));

    this.current = computed(() => {
      const preferred = this.local.activeId;
      const active = this.sessions.value.find((item) => item.id === preferred);
      if (active) return active;
      return this.topLevel.value[0];
    });
  }

  newSession(workspaceId?: string): string {
    const id = crypto.randomUUID();
    const targetWorkspaceId = workspaceId ?? this.current.value?.workspaceId ?? "default";
    const now = Date.now();
    this.pending.set(id, {
      id,
      workspaceId: targetWorkspaceId,
      title: "New conversation",
      createdAt: now,
      updatedAt: now,
      draft: true,
      meta: new SessionMeta(),
    });
    const created = this.sessionsRpc
      .create({ id, workspaceId: targetWorkspaceId })
      .catch((error: unknown) => {
        this.pending.delete(id);
        console.error(error);
      })
      .finally(() => this.creating.delete(id));
    this.creating.set(id, created);
    this.local.activeId = id;
    return id;
  }

  openDraft(workspaceId?: string): string {
    const targetWorkspaceId = workspaceId ?? this.current.value?.workspaceId ?? "default";
    const pendingId = this.creatingDraftByWorkspace.get(targetWorkspaceId);
    if (pendingId) {
      this.local.activeId = pendingId;
      return pendingId;
    }
    const existing = this.topLevel.value.find(
      (item) => item.draft === true && item.workspaceId === targetWorkspaceId,
    );
    if (existing) {
      this.local.activeId = existing.id;
      return existing.id;
    }
    const id = this.newSession(targetWorkspaceId);
    this.creatingDraftByWorkspace.set(targetWorkspaceId, id);
    void this.creating.get(id)?.finally(() => {
      if (this.creatingDraftByWorkspace.get(targetWorkspaceId) === id) {
        this.creatingDraftByWorkspace.delete(targetWorkspaceId);
      }
    });
    return id;
  }

  whenCurrent(id: string, callback: () => void): void {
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

  renameSession(id: string, title: string): void {
    if (!title.trim()) return;
    void this.afterCreate(id, () => this.sessionsRpc.rename({ id, title }));
  }

  commitMeta(id: string): void {
    const meta = this.metaCache.get(id)?.meta;
    if (!meta) return;
    const serialized = ExtensibleFields.serialize(meta);
    void this.afterCreate(id, () => this.sessionsRpc.setMeta({ id, meta: serialized }));
  }

  pinSession(id: string): void {
    void this.afterCreate(id, () => this.sessionsRpc.pin({ id }));
  }

  unpinSession(id: string): void {
    void this.afterCreate(id, () => this.sessionsRpc.unpin({ id }));
  }

  removeSession(id: string): void {
    this.hooks.remove.run(id, () => {
      this.forget(id);
      if (this.local.activeId === id) this.local.activeId = this.remaining([id])[0]?.id ?? "";
    });
  }

  removeWorkspaceSessions(workspaceId: string): void {
    const ids = this.sessionsSync.items.items
      .filter((item) => item.workspaceId === workspaceId)
      .map((item) => item.id);
    for (const id of ids) {
      this.hooks.remove.run(id, () => this.forget(id));
    }
    const remaining = this.remaining(ids);
    if (!remaining.some((item) => item.id === this.local.activeId)) {
      this.local.activeId = remaining[0]?.id ?? "";
    }
  }

  private forget(id: string): void {
    for (const [workspaceId, draftId] of this.creatingDraftByWorkspace) {
      if (draftId === id) this.creatingDraftByWorkspace.delete(workspaceId);
    }
    this.pending.delete(id);
    this.metaCache.delete(id);
    this.storage.scope("session", id).clear();
    void this.afterCreate(id, () => this.sessionsRpc.remove({ id }));
  }

  private remaining(removed: readonly string[]): readonly SessionSummary[] {
    return this.sessionsSync.items.items.filter((item) => !removed.includes(item.id));
  }

  private async afterCreate(id: string, call: () => Promise<void>): Promise<void> {
    await this.creating.get(id);
    await call().catch((error: unknown) => console.error(error));
  }

  // Re-read whenever the synced meta changes, so edits from other clients and the backend show up.
  private resolveMeta(summary: SessionSummary): SessionMeta {
    const cached = this.metaCache.get(summary.id);
    if (cached !== undefined && cached.raw === summary.meta) return cached.meta;
    const meta = SessionMeta.deserialize(summary.meta);
    this.metaCache.set(summary.id, { raw: summary.meta, meta });
    return meta;
  }
}
