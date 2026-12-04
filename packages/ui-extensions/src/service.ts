import { inject } from "@harness/di";
import type { PluginInfo, PluginSource } from "@harness/plugins/types";
import { UiNotificationService } from "@harness/ui-notifications";
import { UiPluginClient } from "@harness/plugins/ui";
import { UiTabsService } from "@harness/ui-workbench";
import { ref, shallowReactive, type Component } from "vue";
import { PluginDetailsTab } from "./details-tab.ts";
import { createPluginMenu, createTitleMenu } from "./menus.ts";

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export class UiExtensionsService {
  private readonly notifications = inject(UiNotificationService);
  private readonly tabs = inject(UiTabsService);
  private readonly client = inject(UiPluginClient);
  readonly plugins = this.client.plugins;
  readonly working = ref(0);
  readonly menu = createPluginMenu(this);
  readonly titleMenu = createTitleMenu();
  readonly panelSections = shallowReactive(new Set<Component<{ query: string }>>());
  readonly detailSections = shallowReactive(new Set<Component<{ plugin: PluginInfo }>>());
  readonly host = ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname)
    ? undefined : location.hostname;

  private nameOf(id: string): string {
    return this.plugins.value?.find((item) => item.id === id)?.name ?? id;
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

  install(source: PluginSource): Promise<void> {
    return this.perform(async () => {
      const info = await this.client.install(source);
      this.open(info);
      this.notifications.success(`Installed ${info.name}`);
    });
  }

  enable(id: string): Promise<void> {
    const name = this.nameOf(id);
    return this.perform(async () => {
      await this.client.enable(id);
      this.notifications.success(`Enabled ${name}`);
    });
  }

  disable(id: string): Promise<void> {
    const name = this.nameOf(id);
    return this.perform(async () => {
      await this.client.disable(id);
      this.notifications.success(`Disabled ${name}`);
    });
  }

  refresh(id: string): Promise<void> {
    const name = this.nameOf(id);
    return this.perform(async () => {
      await this.client.refresh(id);
      this.notifications.success(`Refreshed ${name}`);
    });
  }

  uninstall(id: string): Promise<void> {
    const name = this.nameOf(id);
    return this.perform(async () => {
      await this.client.uninstall(id);
      this.notifications.success(`Uninstalled ${name}`);
    });
  }

  open({ id, name }: Pick<PluginInfo, "id" | "name">): void {
    this.tabs.open(PluginDetailsTab.create({ pluginId: id, name }));
  }

  isOpen(id: string): boolean {
    return this.tabs.groups.value.some(({ activeTabId }) => {
      const descriptor = activeTabId ? this.tabs.get(activeTabId)?.descriptor : undefined;
      return descriptor instanceof PluginDetailsTab && descriptor.pluginId === id;
    });
  }
}
