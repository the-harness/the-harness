// @unocss-include
import { OsFsPath } from "@harness/fs";
import { defineSetup, inject, optionalInject } from "@harness/di";
import { UiCommandsService } from "@harness/ui-commands";
import { UiEditorService } from "@harness/ui-editor";
import { UiSecondarySidebarService } from "@harness/ui-secondary-sidebar";
import { UiWorkspaceService } from "@harness/ui-workspace";
import FilesPanel from "./panels/FilesPanel.vue";
import { UiExplorerService } from "./service.ts";

export const useFilesRevealCommand = defineSetup(() => {
  const explorer = inject(UiExplorerService);
  inject(UiCommandsService).useCommand("files.reveal", (path: OsFsPath) =>
    explorer.revealFile(path),
  );
});

export const useWorkspaceEditorScope = defineSetup(() => {
  const editor = inject(UiEditorService);
  const workspace = inject(UiWorkspaceService);
  editor.useScopePredicate(
    (path) => path instanceof OsFsPath && workspace.activeRoots.value.some((root) => path.isWithin(root)),
  );
});

export const useFilesPanel = defineSetup(() => {
  const secondarySidebar = inject(UiSecondarySidebarService);
  secondarySidebar.usePanel({
    id: "files",
    title: "Files",
    icon: "i-codicon-files",
    component: FilesPanel,
  });
  optionalInject(UiCommandsService)?.useCommand(
    "show-files",
    () => secondarySidebar.open("files"),
    {
      title: "Show Files",
      icon: "i-codicon-files",
    },
  );
});

export { useWorkspaceQuickAccess } from "./quickAccess.ts";
