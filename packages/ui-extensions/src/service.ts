import { inject } from "@harness/di";
import type { ExtensionInfo, ExtensionSource } from "@harness/extensions/types";
import { UiExtensionClient } from "@harness/extensions/ui";
import { UiNotificationService } from "@harness/ui-notifications";
import { UiTabsService } from "@harness/ui-workbench";
import { nextTick, ref, shallowReactive, type Component } from "vue";
import { ExtensionDetailsTab } from "./details-tab.ts";
import { createExtensionMenu, createTitleMenu } from "./menus.ts";

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export class UiExtensionsService {
  private readonly notifications = inject(UiNotificationService);
  private readonly tabs = inject(UiTabsService);
  private readonly client = inject(UiExtensionClient);
  readonly extensions = this.client.extensions;
  readonly working = ref(0);
  private readonly pendingInstalls = shallowReactive(new Map<string, Promise<void>>());
  private readonly pendingManagement = shallowReactive(new Map<string, Promise<void>>());
  readonly menu = createExtensionMenu(this);
  readonly titleMenu = createTitleMenu();
  readonly panelSections = shallowReactive(new Set<Component<{ query: string }>>());
  readonly detailSections = shallowReactive(new Set<Component<{ extension: ExtensionInfo }>>());
  readonly host = ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname)
    ? undefined : location.hostname;

  private nameOf(id: string): string {
    return this.extensions.value?.find((item) => item.id === id)?.name ?? id;
  }

  async perform(task: () => Promise<void>): Promise<void> {
    this.working.value += 1;
    try {
      await task();
    } catch (error) {
      this.notifications.error(errorText(error));
    } finally {
      this.working.value -= 1;
    }
  }

  isInstalling(reference: string): boolean {
    return this.pendingInstalls.has(reference);
  }

  isManaging(id: string): boolean {
    return this.pendingManagement.has(id);
  }

  private manage(id: string, action: () => Promise<void>): Promise<void> {
    const pending = this.pendingManagement.get(id);
    if (pending) return pending;
    const focused = document.activeElement;
    const task = this.perform(action).finally(async () => {
      this.pendingManagement.delete(id);
      await nextTick();
      if (focused instanceof HTMLElement && focused.isConnected && document.activeElement === document.body) {
        focused.focus();
      }
    });
    this.pendingManagement.set(id, task);
    return task;
  }

  install(source: ExtensionSource): Promise<void> {
    const reference = source.reference();
    const pending = this.pendingInstalls.get(reference);
    if (pending) return pending;
    const task = this.perform(async () => {
      const info = await this.client.install(source);
      this.open(info);
      this.notifications.success(`Installed ${info.name}`);
    }).finally(() => { this.pendingInstalls.delete(reference); });
    this.pendingInstalls.set(reference, task);
    return task;
  }

  enable(id: string): Promise<void> {
    const name = this.nameOf(id);
    return this.manage(id, async () => {
      await this.client.enable(id);
      this.notifications.success(`Enabled ${name}`);
    });
  }

  disable(id: string): Promise<void> {
    const name = this.nameOf(id);
    return this.manage(id, async () => {
      await this.client.disable(id);
      this.notifications.success(`Disabled ${name}`);
    });
  }

  refresh(id: string): Promise<void> {
    const name = this.nameOf(id);
    return this.manage(id, async () => {
      await this.client.refresh(id);
      this.notifications.success(`Refreshed ${name}`);
    });
  }

  uninstall(id: string): Promise<void> {
    const name = this.nameOf(id);
    return this.manage(id, async () => {
      await this.client.uninstall(id);
      this.notifications.success(`Uninstalled ${name}`);
    });
  }

  open({ id, name }: Pick<ExtensionInfo, "id" | "name">): void {
    this.tabs.open(ExtensionDetailsTab.create({ extensionId: id, name }));
  }

  isOpen(id: string): boolean {
    return this.tabs.groups.value.some(({ activeTabId }) => {
      const descriptor = activeTabId ? this.tabs.get(activeTabId)?.descriptor : undefined;
      return descriptor instanceof ExtensionDetailsTab && descriptor.extensionId === id;
    });
  }
}
