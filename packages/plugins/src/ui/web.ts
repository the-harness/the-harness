import { CurrentScope, inject, type Scope } from "@harness/di";
import type { PluginInfo } from "../types.ts";
import { UiNotificationService } from "@harness/ui-notifications";
import { onScopeDispose, watch } from "vue";
import { UiPluginClient } from "./index.ts";
import { pluginWebEntryPrefix, webPluginEntry } from "./web-entry.ts";

export interface WebPluginModule {
  setup(): void;
}

interface WebPluginMount {
  readonly revision: string;
  scope?: Scope;
}

export function useWebPlugins(): void {
  const parent = inject(CurrentScope);
  const plugins = inject(UiPluginClient);
  const notifications = inject(UiNotificationService);
  const mounts = new Map<string, WebPluginMount>();

  function dispose(mount: WebPluginMount): void {
    try {
      mount.scope?.dispose();
    } catch (error) {
      notifications.error(error instanceof Error ? error.message : String(error));
    }
  }

  async function load(plugin: PluginInfo, mount: WebPluginMount): Promise<void> {
    try {
      const entry = `${pluginWebEntryPrefix}${mount.revision}.js`;
      const module = (await import(/* @vite-ignore */ entry)) as Partial<WebPluginModule>;
      if (mounts.get(plugin.id) !== mount) return;
      const { setup } = module;
      if (typeof setup !== "function") {
        throw new Error("Export a setup function from the web entry.");
      }
      const scope = parent.createChild({ id: `web-plugin:${plugin.id}` });
      mount.scope = scope;
      scope.setup(() => {
        const result: unknown = setup();
        if (result && typeof (result as PromiseLike<unknown>).then === "function") {
          void Promise.resolve(result).catch(() => {});
          throw new Error("Web plugin setup must be synchronous.");
        }
      });
    } catch (error) {
      if (mounts.get(plugin.id) !== mount) return;
      dispose(mount);
      const message = error instanceof Error ? error.message : String(error);
      notifications.error(`${plugin.name}: ${message}`);
    }
  }

  watch(() => plugins.plugins.value, (items) => {
    const next = new Map(items?.map((plugin) => [plugin.id, plugin.activeEntries?.[webPluginEntry]]));
    for (const [id, mount] of mounts) {
      if (next.get(id) === mount.revision) continue;
      mounts.delete(id);
      dispose(mount);
    }
    for (const plugin of items ?? []) {
      const revision = plugin.activeEntries?.[webPluginEntry];
      if (!revision || mounts.has(plugin.id)) continue;
      const mount: WebPluginMount = { revision };
      mounts.set(plugin.id, mount);
      void load(plugin, mount);
    }
  }, { immediate: true });

  onScopeDispose(() => {
    const previous = [...mounts.values()];
    mounts.clear();
    for (const mount of previous) dispose(mount);
  });
}
