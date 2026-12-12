import { defineSetup, inject } from "@harness/di";
import { FolderExtensionSource } from "@harness/extensions/types";
import { UiCommandsService } from "@harness/ui-commands";
import { UiFilePickerService } from "@harness/ui-file-picker";
import { MenuAction } from "@harness/ui-menu";
import { UiTabsService, UiWorkbenchService } from "@harness/ui-workbench";
import { ExtensionDetailsTab } from "./details-tab.ts";
import { installExtensionFromFolder } from "./folder.ts";
import ExtensionDetails from "./ExtensionDetails.vue";
import ExtensionsPanel from "./ExtensionsPanel.vue";
import { UiExtensionsService } from "./service.ts";

export const useExtensionDetailsTabRenderer = defineSetup(() => {
  inject(UiTabsService).useRenderer({
    descriptor: ExtensionDetailsTab,
    component: ExtensionDetails,
    icon: "i-codicon-extensions",
    location: "within",
  });
});

export const useExtensionsPanel = defineSetup(() => {
  const extensions = inject(UiExtensionsService);
  inject(UiWorkbenchService).use({
    id: "harness.extensions",
    panels: [
      {
        id: "extensions",
        title: "Extensions",
        icon: "i-codicon-extensions",
        component: ExtensionsPanel,
        location: "left",
        presentation: "view",
        titleActions: [{
          id: "manage-extensions",
          title: "Extensions Actions",
          icon: "i-codicon-ellipsis",
          menu: () => extensions.titleMenu.resolve(),
        }],
      },
    ],
  });
});

export const useShowExtensionsCommand = defineSetup(() => {
  const workbench = inject(UiWorkbenchService);
  inject(UiCommandsService).useCommand("show-extensions", () => workbench.open("extensions"), {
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
