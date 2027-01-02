import { brand } from "@harness/brand";
import { brandedSchema } from "@harness/brand/zod";
import { optionalInject } from "@harness/di";
import { HookSlot } from "@harness/hooks";
import { RpcClientService } from "@harness/rpc";
import { UiKeybindingsService } from "@harness/ui-keybindings";
import { UiNotificationService } from "@harness/ui-notifications";
import { TabWithSeedSync, UiStorageService } from "@harness/ui-storage";
import { computed, reactive, shallowReactive, type Ref } from "vue";
import { z } from "zod";
import { SessionsRpcContract } from "../contract.ts";
import type { SessionId } from "../types.ts";
import { createSessionMenu } from "./menus.ts";

export { SessionsRpcContract } from "../contract.ts";
export type { SessionId } from "../types.ts";
export type { SessionMenuContext } from "./menus.ts";

/** Extensible interface: open, open-in-tab, and remove hooks for sessions. */
export interface UiSessionManagerHooks {
  readonly open: HookSlot<SessionId, boolean | void>;
  readonly openTab: HookSlot<SessionId, boolean | void>;
  readonly remove: HookSlot<SessionId, void>;
}

export interface UiSessionCreateOptions {
  readonly id?: SessionId;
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
  readonly activeId: Ref<SessionId | undefined>;
  readonly hooks: UiSessionManagerHooks = {
    open: new HookSlot(),
    openTab: new HookSlot(),
    remove: new HookSlot(),
  };

  private readonly storage = optionalInject(UiStorageService);
  private readonly notifications = optionalInject(UiNotificationService);
  private readonly sessionsRpc = optionalInject(RpcClientService)?.use(SessionsRpcContract);
  private readonly creating = shallowReactive(new Map<SessionId, Promise<void>>());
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
    this.activeId = computed({
      get: () => (this.local.activeId === "" ? undefined : this.local.activeId),
      set: (id) => {
        this.local.activeId = id ?? "";
      },
    });
  }

  create(options?: UiSessionCreateOptions): SessionId {
    const id = options?.id ?? brand<SessionId>(crypto.randomUUID());
    const created = (this.sessionsRpc?.create({ id }) ?? Promise.resolve(id))
      .then(() => undefined)
      .catch((error: unknown) => {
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

  open(id: SessionId): void {
    this.hooks.open.run(id, (sessionId) => {
      this.activeId.value = sessionId;
    });
  }

  openTab(id: SessionId): void {
    this.hooks.openTab.run(id, () => undefined);
  }

  remove(id: SessionId): void {
    this.hooks.remove.run(id, () => {
      this.storage?.scope("session", id).clear();
      void this.afterCreate(id, () => this.sessionsRpc?.remove({ id }) ?? Promise.resolve());
      if (this.local.activeId === id) this.local.activeId = "";
    });
  }

  private async afterCreate(id: SessionId, call: () => Promise<void>): Promise<void> {
    await this.waitCreated(id);
    await call().catch((error: unknown) => console.error(error));
  }
}
