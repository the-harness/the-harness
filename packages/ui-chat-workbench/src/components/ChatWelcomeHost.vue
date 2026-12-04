<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { UiModelSelectionService } from "@harness/model-selection/ui";
import { useOptionalService, useService } from "@harness/ui-di";
import { UiSessionLauncherService } from "@harness/ui-session-launcher";
import { UiSettingsService } from "@harness/ui-settings";
import { UiWorkbenchService } from "@harness/ui-workbench";
import { UiWorkspaceService, type Workspace } from "@harness/ui-workspace";
import ChatWelcome from "./ChatWelcome.vue";

const props = defineProps<{
  readonly workspaceId?: string;
}>();

const workbench = useService(UiWorkbenchService);
const settings = useOptionalService(UiSettingsService);
const modelSelection = useService(UiModelSelectionService);
const launcher = useService(UiSessionLauncherService);
const workspaceService = useService(UiWorkspaceService);

const createWorkspaceAction = computed(() => {
  const command = [...workbench.extensions.values()]
    .flatMap((extension) => extension.commands ?? [])
    .find((item) => item.id === "create-workspace");
  if (command) return command.run;
  const fallback = workbench
    .panels()
    .find((panel) => panel.id === "sessions")
    ?.titleActions?.find((item) => item.id === "open-folder-as-workspace");
  return fallback && "run" in fallback ? fallback.run : undefined;
});

const modelsResolved = ref(modelSelection.models.value.length > 0);
if (!modelsResolved.value) {
  void modelSelection.refreshModels().finally(() => {
    modelsResolved.value = true;
  });
}
watch(
  () => modelSelection.models.value.length,
  (count) => {
    if (count > 0) modelsResolved.value = true;
  },
);

const hasProvider = computed(() => !modelsResolved.value || modelSelection.models.value.length > 0);

function startConversation(workspaceId?: string) {
  if (workspaceId && workspaceId !== "default") {
    workspaceService.activeWorkspaceId.value = workspaceId;
  }
  const targetWorkspaceId =
    workspaceId ?? props.workspaceId ?? workspaceService.currentWorkspace.value?.id;
  launcher.openDraft(targetWorkspaceId);
}

function openWorkspace(workspace: Workspace) {
  workspaceService.activeWorkspaceId.value = workspace.id;
  workbench.openPrimary("workspace", workspace.id);
}

function openProviders() {
  settings?.open("providers");
}
</script>

<template>
  <ChatWelcome
    :workspaces="workspaceService.workspaces.value"
    :active-workspace-id="workspaceService.currentWorkspace.value?.id"
    :has-provider="hasProvider"
    :can-create-workspace="Boolean(createWorkspaceAction)"
    :can-open-providers="true"
    @new-conversation="startConversation"
    @create-workspace="createWorkspaceAction?.()"
    @open-workspace="openWorkspace"
    @open-providers="openProviders"
  />
</template>
