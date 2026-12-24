import type { CurrentScope, Scope } from "@harness/di";
import type { RemotePackageClient } from "@harness/remote-package/client";
import type { UiNotificationService } from "@harness/ui-notifications";
import { onScopeDispose, watch } from "vue";
import type { ExtensionInfo } from "../types.ts";
import type { UiExtensionClient } from "./index.ts";
import { webExtensionEntry } from "./web-entry.ts";

export interface WebExtensionModule {
  setup(): void;
}

interface WebExtensionMount {
  readonly revision: string;
  scope?: Scope;
}

export function mountWebExtensions(
  parent: CurrentScope,
  extensions: UiExtensionClient,
  remotePackages: RemotePackageClient,
  notifications: UiNotificationService,
): void {
  const mounts = new Map<string, WebExtensionMount>();

  function dispose(mount: WebExtensionMount): void {
    try {
      mount.scope?.dispose();
    } catch (error) {
      notifications.error(error instanceof Error ? error.message : String(error));
    }
  }

  async function load(extension: ExtensionInfo, mount: WebExtensionMount): Promise<void> {
    const scope = parent.createChild({ id: `web-extension:${extension.id}` });
    mount.scope = scope;
    try {
      const module = await scope.run(() =>
        remotePackages.load<Partial<WebExtensionModule>>({
          id: extension.id,
          revision: mount.revision,
          dependencies: extension.dependencies,
        }),
      );
      if (mounts.get(extension.id) !== mount) return;
      const { setup } = module;
      if (typeof setup !== "function") {
        throw new Error("Export a setup function from the web entry.");
      }
      scope.setup(() => {
        const result: unknown = setup();
        if (result && typeof (result as PromiseLike<unknown>).then === "function") {
          void Promise.resolve(result).catch(() => {});
          throw new Error("Web extension setup must be synchronous.");
        }
      });
    } catch (error) {
      if (mounts.get(extension.id) !== mount) return;
      dispose(mount);
      const message = error instanceof Error ? error.message : String(error);
      notifications.error(`${extension.name}: ${message}`);
    }
  }

  watch(
    () => extensions.extensions.value,
    (items) => {
      const next = new Map(
        items?.map((extension) => [extension.id, extension.activeEntries?.[webExtensionEntry]]),
      );
      for (const [id, mount] of mounts) {
        if (next.get(id) === mount.revision) continue;
        mounts.delete(id);
        dispose(mount);
      }
      for (const extension of items ?? []) {
        const revision = extension.activeEntries?.[webExtensionEntry];
        if (!revision || mounts.has(extension.id)) continue;
        const mount: WebExtensionMount = { revision };
        mounts.set(extension.id, mount);
        void load(extension, mount);
      }
    },
    { immediate: true },
  );

  onScopeDispose(() => {
    const previous = [...mounts.values()];
    mounts.clear();
    for (const mount of previous) dispose(mount);
  });
}
