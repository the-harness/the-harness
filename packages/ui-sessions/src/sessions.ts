import { brand } from "@harness/brand";
import { brandedSchema } from "@harness/brand/zod";
import { inject, optionalInject } from "@harness/di";
import { HookSlot } from "@harness/hooks";
import type { SessionId, SessionInfo } from "@harness/session-manager/types";
import { UiKeybindingsService } from "@harness/ui-keybindings";
import { RpcClientService } from "@harness/rpc";
import { StateSyncClientService } from "@harness/state-sync";
import { UiStorageService } from "@harness/ui-storage";
import { UiNotificationService } from "@harness/ui-notifications";
import type { WorkspaceId } from "@harness/workspace-catalog/types";
import { computed, nextTick, shallowReactive, watch, type ComputedRef, type Ref } from "vue";
import { z } from "zod";
import {
  SessionDigest,
  SessionDigestRpcContract,
  SessionDigestStateSyncContract,
  SessionsRpcContract,
  SessionsStateSyncContract,
  SessionTitleRpcContract,
  toSessionView,
  type SessionView,
} from "./types.ts";
import { createSessionMenu } from "./menus.ts";

export type { SessionMenuContext } from "./menus.ts";

// Extensible hooks for labeling, opening, opening tabs and removing conversations.
export interface UiSessionsHooks {
  readonly label: HookSlot<SessionDigest, string | undefined>;
  readonly open: HookSlot<SessionView, boolean | void>;
  readonly openTab: HookSlot<SessionView, boolean | void>;
  readonly remove: HookSlot<SessionId, void>;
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
  readonly activeId: Ref<SessionId | "">;
  readonly sessions: ComputedRef<readonly SessionView[]>;
  readonly synced: ComputedRef<boolean>;
  readonly topLevel: ComputedRef<readonly SessionView[]>;
  readonly current: ComputedRef<SessionView | undefined>;
  readonly hooks: UiSessionsHooks = {
    label: new HookSlot(),
    open: new HookSlot(),
    openTab: new HookSlot(),
    remove: new HookSlot(),
  };

  private readonly storage = inject(UiStorageService);
  private readonly notifications = optionalInject(UiNotificationService);
  private readonly sessionsSync = inject(StateSyncClientService).use(SessionsStateSyncContract);
  private readonly digestsSync = inject(StateSyncClientService).use(SessionDigestStateSyncContract);
  private readonly sessionsRpc = inject(RpcClientService).use(SessionsRpcContract);
  private readonly digestRpc = inject(RpcClientService).use(SessionDigestRpcContract);
  private readonly titleRpc = inject(RpcClientService).use(SessionTitleRpcContract);
  private readonly creating = shallowReactive(new Map<SessionId, Promise<void>>());
  private readonly creatingDraftByWorkspace = new Map<WorkspaceId, SessionId>();
  private readonly pending = shallowReactive(new Map<SessionId, SessionView>());
  private readonly local = this.storage.use("core:ui-sessions:local", {
    activeId: z.union([brandedSchema<SessionId>(z.string()), z.literal("")]).default(""),
  });
  private readonly digestCache = new Map<
    SessionId,
    { readonly raw: Readonly<Record<string, unknown>> | undefined; readonly digest: SessionDigest }
  >();

  constructor() {
    this.activeId = computed({
      get: () => {
        const preferred = this.local.activeId;
        if (!this.sessionsSync.items.synced || (preferred !== "" && this.creating.has(preferred))) return preferred;
        return this.current.value?.id ?? "";
      },
      set: (id) => {
        this.local.activeId = id;
      },
    });

    this.synced = computed(() => this.sessionsSync.items.synced);
    watch(
      () => this.sessionsSync.items.synced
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
      const syncedItems = this.sessionsSync.items.items;
      const syncedIds = new Set(syncedItems.map((item) => item.id));
      const pendingItems = [...this.pending.values()].filter((item) => !syncedIds.has(item.id));
      const resolved = syncedItems
        .map((info) =>
          toSessionView(
            info,
            this.digestsSync.digests.items.get(info.id),
            (digest) => this.hooks.label.run(digest, () => undefined),
            (id, rawDigest) => this.resolveDigest(id, rawDigest),
          ),
        )
        .sort((a, b) => b.updatedAt - a.updatedAt);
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

  newSession(workspaceId?: WorkspaceId): SessionId {
    const id = brand<SessionId>(crypto.randomUUID());
    const targetWorkspaceId = workspaceId ?? this.current.value?.workspaceId ?? brand<WorkspaceId>("default");
    const now = Date.now();
    this.pending.set(id, {
      id,
      workspaceId: targetWorkspaceId,
      title: "New conversation",
      createdAt: now,
      updatedAt: now,
      draft: true,
      digest: new SessionDigest(),
    });
    const created = Promise.all([
      this.digestRpc.init({ id, workspaceId: targetWorkspaceId }),
      this.sessionsRpc.create({ id, draft: true }),
    ])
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
    this.local.activeId = id;
    return id;
  }

  openDraft(workspaceId?: WorkspaceId): SessionId {
    const targetWorkspaceId = workspaceId ?? this.current.value?.workspaceId ?? brand<WorkspaceId>("default");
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

  renameSession(id: SessionId, title: string): void {
    if (!title.trim()) return;
    void this.afterCreate(id, () => this.titleRpc.rename({ id, title }));
  }

  removeSession(id: SessionId): void {
    this.hooks.remove.run(id, () => {
      this.forget(id);
      if (this.local.activeId === id) this.local.activeId = this.remaining([id])[0]?.id ?? "";
    });
  }

  removeWorkspaceSessions(workspaceId: WorkspaceId): void {
    const ids = this.sessions.value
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

  private forget(id: SessionId): void {
    for (const [workspaceId, draftId] of this.creatingDraftByWorkspace) {
      if (draftId === id) this.creatingDraftByWorkspace.delete(workspaceId);
    }
    this.pending.delete(id);
    if (!this.sessionsSync.items.items.some((item) => item.id === id)) this.releaseSessionState(id);
    void this.afterCreate(id, () => this.sessionsRpc.remove({ id }));
  }

  private releaseSessionState(id: SessionId): void {
    this.digestCache.delete(id);
    this.storage.scope("session", id).clear();
  }

  private remaining(removed: readonly SessionId[]): readonly SessionInfo[] {
    return this.sessionsSync.items.items.filter((item) => !removed.includes(item.id));
  }

  private async afterCreate(id: SessionId, call: () => Promise<void>): Promise<void> {
    await this.creating.get(id);
    await call().catch((error: unknown) => console.error(error));
  }

  private resolveDigest(
    id: SessionId,
    rawDigest: Readonly<Record<string, unknown>> | undefined,
  ): SessionDigest {
    const cached = this.digestCache.get(id);
    if (cached !== undefined && cached.raw === rawDigest) return cached.digest;
    const digest = SessionDigest.deserialize(rawDigest);
    this.digestCache.set(id, { raw: rawDigest, digest });
    return digest;
  }
}
