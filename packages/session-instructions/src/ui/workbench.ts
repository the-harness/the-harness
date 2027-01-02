import { defineSetup } from "@harness/di";
import { WorkspaceSettingsSlot } from "@harness/ui-workspace";
import WorkspaceInstructionsSetting from "./WorkspaceInstructionsSetting.vue";

export const useWorkspaceInstructionsSetting = defineSetup(() => {
  WorkspaceSettingsSlot.use(WorkspaceInstructionsSetting);
});
