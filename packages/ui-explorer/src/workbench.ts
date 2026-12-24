// @unocss-include
import { OsFsPath } from "@harness/fs";
import { createDescriptor, defineSetup, inject, optionalInject } from "@harness/di";
import { UiCommandsService } from "@harness/ui-commands";
import { UiEditorService } from "@harness/ui-editor";
import { UiKeybindingsService } from "@harness/ui-keybindings";
import { UiSecondarySidebarService } from "@harness/ui-secondary-sidebar";
import { UiWorkspaceManagerService } from "@harness/ui-workspace";
import FilesPanel from "./panels/FilesPanel.vue";
import { UiExplorerService } from "./service.ts";

export const useFilesRevealCommand = defineSetup(() => {
  const workspace = inject(UiWorkspaceManagerService);
  inject(UiCommandsService).useCommand("files.reveal", (path: OsFsPath) => {
    const current = workspace.currentWorkspace.value;
    if (!current) return false;
    return workspace.scope(current.id).getOptional(UiExplorerService)?.revealFile(path) ?? false;
  });
});

export const useWorkspaceEditorScope = defineSetup(() => {
  const editor = inject(UiEditorService);
  const workspace = inject(UiWorkspaceManagerService);
  editor.useScopePredicate(
    (path) => path instanceof OsFsPath && workspace.activeRoots.value.some((root) => path.isWithin(root)),
  );
});

export const useFilesPanel = defineSetup(() => {
  const workspaceManager = inject(UiWorkspaceManagerService);
  const secondarySidebar = inject(UiSecondarySidebarService);
  optionalInject(UiCommandsService)?.useCommand(
    "show-files",
    () => {
      const current = workspaceManager.currentWorkspace.value;
      const target = current
        ? (workspaceManager.scope(current.id).getOptional(UiSecondarySidebarService) ?? secondarySidebar)
        : secondarySidebar;
      target.open("files");
    },
    {
      title: "Show Files",
      icon: "i-codicon-files",
    },
  );
  const shortcuts = optionalInject(UiKeybindingsService)?.use(
    "files",
    {
      openToSide: { label: "Open to the Side", key: "ctrl+Enter" },
      rename: { label: "Rename", key: "F2", mac: "Enter" },
      delete: { label: "Delete", key: "Delete", mac: "mod+Backspace" },
    },
    { category: "Explorer" },
  );
  workspaceManager.hooks.setup.use(({ scope }, next) => {
    scope.provide(createDescriptor(UiExplorerService, shortcuts));
    scope.setup(() => {
      inject(UiSecondarySidebarService).usePanel({
        id: "files",
        title: "Files",
        icon: "i-codicon-files",
        component: FilesPanel,
      });
    });
    next();
  });
});

export { useWorkspaceQuickAccess } from "./quickAccess.ts";
