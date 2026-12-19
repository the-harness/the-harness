import { CurrentScope, defineSetup, inject } from "@harness/di";
import { RemotePackageClient } from "@harness/remote-package/client";
import { UiCommandsService } from "@harness/ui-commands";
import { UiFilePickerService } from "@harness/ui-file-picker";
import { MenuAction } from "@harness/ui-menu";
import { UiNotificationService } from "@harness/ui-notifications";
import { UiPrimarySidebarService } from "@harness/ui-primary-sidebar";
import { UiTabsService } from "@harness/ui-tabs";
import { computed } from "vue";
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

export const useExtensionDetailsTabRenderer = defineSetup(() => {
  inject(UiTabsService).useRenderer({
    descriptor: ExtensionDetailsTab,
    component: ExtensionDetails,
    icon: "i-codicon-extensions",
  });
});

export const useExtensionsPanel = defineSetup(() => {
  const extensions = inject(UiExtensionsService);
  inject(UiPrimarySidebarService).usePanel({
    id: "extensions",
    title: "Extensions",
    icon: "i-codicon-extensions",
    component: ExtensionsPanel,
    titleActions: [{
      id: "manage-extensions",
      title: "Extensions Actions",
      icon: "i-codicon-ellipsis",
      menu: computed(() => extensions.titleMenu.resolve()),
    }],
  });
});

export const useShowExtensionsCommand = defineSetup(() => {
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
    new MenuAction({
      id: "from-folder",
      label: "Install from Folder…",
      run: () => installExtensionFromFolder(extensions, files),
    }),
  ]);
});

export const useFolderExtensionReloadMenu = defineSetup(() => {
  const extensions = inject(UiExtensionsService);
  extensions.menu.groups.manage.use(({ extension }, next) => [
    new MenuAction({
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
