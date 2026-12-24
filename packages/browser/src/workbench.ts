import { brand } from "@harness/brand";
import { UiConfigService } from "@harness/config/ui";
import { defineSetup, inject } from "@harness/di";
import type { SessionId } from "@harness/session-manager/types";
import { UiSessionManagerService } from "@harness/session-manager/ui";
import { UiStatusBarService } from "@harness/ui-status-bar";
import { StorageSync, UiStorageService } from "@harness/ui-storage";
import {
  type OpenTabOptions,
  type TabDescriptor,
  type TabInstance,
  UiTabsService,
} from "@harness/ui-tabs";
import { ExtensibleVariants, type SerializedVariant } from "@harness/variants";
import { watch, watchEffect } from "reactivity";
import { z } from "zod";
import { BrowserBackendField, BrowserProxyModeField } from "./config.ts";

export interface SessionBrowserTabPersistenceOptions<
  T extends TabDescriptor & { readonly sessionId: string; validate?(): void },
> {
  readonly type: abstract new (...args: never[]) => T;
  readonly storageKey: string;
  readonly sync: StorageSync;
  readonly waitForPrimaryGroup?: boolean;
  readonly openTab?: (tabs: UiTabsService, descriptor: T, options: OpenTabOptions) => TabInstance;
}

const sessionBrowserSchema = {
  tabs: z
    .array(
      z.object({
        input: z.unknown(),
        pinned: z.boolean().optional(),
      }),
    )
    .default([]),
};

/**
 * Registers the `harness.browser.open` status bar item and keeps its command synced with
 * the configured browser backend and proxy mode.
 */
export const useBrowserStatusBar = defineSetup(() => {
  const browserStatusItem = inject(UiStatusBarService).useItem({
    id: "harness.browser.open",
    name: "In-App Browser",
    alignment: "right",
    priority: 120,
    visible: true,
  });
  browserStatusItem.text = "$(globe) Browser";
  browserStatusItem.tooltip = "Open In-App Browser Tab";
  const config = inject(UiConfigService);
  const browserBackend = config.use(BrowserBackendField);
  const browserProxyMode = config.use(BrowserProxyModeField);
  watchEffect(() => {
    browserStatusItem.command =
      browserBackend.value === "cdp"
        ? "browser.cdp.open"
        : browserProxyMode.value === "standalone"
          ? "browser.standalone.open"
          : "browser.open";
  });
});

/**
 * Binds a browser tab descriptor type to its owning session (`tabs.hooks.when`) and
 * restores/persists open tabs per session in `UiStorageService`.
 */
export function useSessionBrowserTabPersistence<
  T extends TabDescriptor & { readonly sessionId: string; validate?(): void },
>(options: SessionBrowserTabPersistenceOptions<T>): void {
  const tabs = inject(UiTabsService);
  const sessions = inject(UiSessionManagerService);
  const storage = inject(UiStorageService);
  const descriptorSessionOwners = new WeakMap<TabDescriptor, SessionId>();

  tabs.hooks.when.use((descriptor, next) => {
    if (descriptor instanceof options.type) {
      const ownerSessionId: SessionId | undefined =
        descriptorSessionOwners.get(descriptor) ??
        (descriptor.sessionId.startsWith("chat-")
          ? brand<SessionId>(descriptor.sessionId.slice("chat-".length))
          : sessions.activeId.value || undefined);
      if (ownerSessionId) {
        descriptorSessionOwners.set(descriptor, ownerSessionId);
        return () => sessions.activeId.value === ownerSessionId;
      }
    }
    return next();
  });

  const storeFor = (id: SessionId) =>
    storage.scope("session", id).use(options.storageKey, sessionBrowserSchema, options.sync);
  const restored = new Set<SessionId>();

  watch(
    () =>
      options.waitForPrimaryGroup && !tabs.primaryGroupId.value
        ? undefined
        : sessions.activeId.value,
    (id) => {
      if (!id || restored.has(id)) return;
      restored.add(id);
      for (const entry of storeFor(id).tabs) {
        if (!entry.input || typeof entry.input !== "object") continue;
        try {
          const descriptor = ExtensibleVariants.deserialize(entry.input as SerializedVariant);
          if (!(descriptor instanceof options.type)) continue;
          descriptor.validate?.();
          const openOptions: OpenTabOptions = {
            preserveFocus: true,
            pinned: entry.pinned ?? descriptor.pinned,
            keepMounted: true,
            when: () => sessions.activeId.value === id,
          };
          const tab = options.openTab
            ? options.openTab(tabs, descriptor, openOptions)
            : tabs.open(descriptor, openOptions);
          descriptorSessionOwners.set(tab.descriptor, id);
        } catch {}
      }
    },
    { immediate: true },
  );

  watch(
    () => {
      const grouped = new Map<SessionId, Array<{ input: unknown; pinned: boolean }>>();
      for (const id of restored) grouped.set(id, []);
      for (const { descriptor, pinned } of tabs.tabs.values()) {
        if (!(descriptor instanceof options.type)) continue;
        const owner = descriptorSessionOwners.get(descriptor);
        if (!owner) continue;
        const list = grouped.get(owner) ?? [];
        list.push({ input: ExtensibleVariants.serialize(descriptor), pinned });
        grouped.set(owner, list);
      }
      return grouped;
    },
    (grouped) => {
      for (const [id, entries] of grouped) {
        const store = storeFor(id);
        if (JSON.stringify(store.tabs) !== JSON.stringify(entries)) store.tabs = entries;
      }
    },
    { flush: "post" },
  );
}
