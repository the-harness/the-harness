import { AllAccessCapabilities } from "@harness/access";
import { UiAccessService } from "@harness/access/ui";
import { CurrentScope, defineSetup, inject, optionalInject, type Descriptor, type Scope } from "@harness/di";
import { UiGatewayService } from "@harness/gateway/ui";
import type { HarnessId } from "@harness/harness-identity/types";
import { RemotePackageClient } from "@harness/remote-package/client";
import { UiCommandsService } from "@harness/ui-commands";
import { UiFilePickerService } from "@harness/ui-file-picker";
import { MenuAction } from "@harness/ui-menu";
import { UiNotificationService } from "@harness/ui-notifications";
import { UiPrimarySidebarService } from "@harness/ui-primary-sidebar";
import { UiTabsService } from "@harness/ui-tabs";
import { computed, onScopeDispose, watch } from "vue";
import { FolderExtensionSource } from "../types.ts";
import { UiExtensionClient } from "./client.ts";
import { ExtensionDetailsTab } from "./details-tab.ts";
import ExtensionDetails from "./ExtensionDetails.vue";
import ExtensionsPanel from "./ExtensionsPanel.vue";
import { installExtensionFromFolder } from "./folder.ts";
import { UiExtensionsService } from "./service.ts";
import { mountWebExtensions } from "./web.ts";

export const useWebExtensions = defineSetup(() => {
  mountWebExtensions(
    inject(CurrentScope),
    inject(UiExtensionClient),
    inject(RemotePackageClient),
    inject(UiNotificationService),
  );
});

export const useRemoteWebExtensions = defineSetup(
  (createRemotePackageClient: (harnessId: HarnessId) => Descriptor<RemotePackageClient>) => {
    const uiAccess = inject(UiAccessService);
    const gateway = inject(UiGatewayService);
    const remoteExtensionScopes = new Map<string, Scope>();
    watch(
      () =>
        uiAccess.can(AllAccessCapabilities.create())
          ? gateway.harnesses.value.filter(
              (item) =>
                item.harnessId !== gateway.defaultHarnessId.value && item.status === "connected",
            )
          : [],
      (items) => {
        const active = new Set(items.map((item) => item.harnessId));
        for (const [id, scope] of remoteExtensionScopes) {
          if (active.has(id)) continue;
          remoteExtensionScopes.delete(id);
          scope.dispose();
        }
        for (const { harnessId } of items) {
          if (remoteExtensionScopes.has(harnessId)) continue;
          const scope = gateway
            .scope(harnessId)
            .createChild({ id: `remote-extensions:${harnessId}` });
          scope.provide(createRemotePackageClient(harnessId));
          remoteExtensionScopes.set(harnessId, scope);
          scope.setup(() => useWebExtensions());
        }
      },
      { immediate: true },
    );
    onScopeDispose(() => {
      for (const scope of remoteExtensionScopes.values()) scope.dispose();
      remoteExtensionScopes.clear();
    });
  },
);

export const useExtensionDetailsTabRenderer = defineSetup(() => {
  inject(UiTabsService).useRenderer({
    descriptor: ExtensionDetailsTab,
    component: ExtensionDetails,
    icon: "i-codicon-extensions",
  });
});

export const useExtensionsPanel = defineSetup(() => {
  if (optionalInject(UiAccessService)?.can(AllAccessCapabilities.create()) === false) return;
  const extensions = inject(UiExtensionsService);
  inject(UiPrimarySidebarService).usePanel({
    id: "extensions",
    title: "Extensions",
    icon: "i-codicon-extensions",
    component: ExtensionsPanel,
    titleActions: [
      {
        id: "manage-extensions",
        title: "Extensions Actions",
        icon: "i-codicon-ellipsis",
        menu: computed(() => extensions.titleMenu.resolve()),
      },
    ],
  });
});

export const useShowExtensionsCommand = defineSetup(() => {
  if (optionalInject(UiAccessService)?.can(AllAccessCapabilities.create()) === false) return;
  const primarySidebar = inject(UiPrimarySidebarService);
  inject(UiCommandsService).useCommand("show-extensions", () => primarySidebar.open("extensions"), {
    title: "Show Extensions",
    icon: "i-codicon-extensions",
  });
});

export const useFolderExtensionInstallMenu = defineSetup(() => {
  const extensions = inject(UiExtensionsService);
  const files = inject(UiFilePickerService);
  extensions.titleMenu.groups.install.use((_context, next) => [
    ...next(),
    MenuAction.create({
      id: "from-folder",
      label: "Install from Folder…",
      run: () => installExtensionFromFolder(extensions, files),
    }),
  ]);
});

export const useFolderExtensionReloadMenu = defineSetup(() => {
  const extensions = inject(UiExtensionsService);
  extensions.menu.groups.manage.use(({ extension }, next) => [
    MenuAction.create({
      id: "reload",
      label: "Reload",
      disabled: extension.state === "loading",
      visible: extension.source instanceof FolderExtensionSource && extension.enabled,
      run: () => extensions.refresh(extension.id),
    }),
    ...next(),
  ]);
});

export const useInstallExtensionFolderCommand = defineSetup(() => {
  const extensions = inject(UiExtensionsService);
  const files = inject(UiFilePickerService);
  inject(UiCommandsService).useCommand(
    "install-extension-folder",
    () => installExtensionFromFolder(extensions, files),
    { title: "Extensions: Install from Folder…" },
  );
});
