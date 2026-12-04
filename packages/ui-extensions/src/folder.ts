import { inject } from "@harness/di";
import { FolderPluginSource } from "@harness/plugins/types";
import { UiCommandsService } from "@harness/ui-commands";
import { UiFilePickerService } from "@harness/ui-file-picker";
import { MenuAction } from "@harness/ui-menu";
import { UiExtensionsService } from "./service.ts";

export function useFolderPlugins(): void {
  const plugins = inject(UiExtensionsService);
  const files = inject(UiFilePickerService);
  const install = async () => {
    const path = await files.pickFolder({
      title: plugins.host ? `Install Extension from Folder on ${plugins.host}` : "Install Extension from Folder",
      confirmLabel: "Install",
    });
    if (path) await plugins.install(FolderPluginSource.create({ path }));
  };
  plugins.titleMenu.groups.install.use((_context, next) => [
    ...next(),
    new MenuAction({ id: "from-folder", label: "Install from Folder…", run: install }),
  ]);
  plugins.menu.groups.manage.use(({ plugin }, next) => [
    new MenuAction({
      id: "reload", label: "Reload", disabled: plugin.state === "loading",
      visible: plugin.source instanceof FolderPluginSource && plugin.enabled,
      run: () => plugins.refresh(plugin.id),
    }),
    ...next(),
  ]);
  inject(UiCommandsService).useCommand("install-extension-folder", install, {
    title: "Extensions: Install from Folder…",
  });
}
