<script setup lang="ts">
import { computed, onScopeDispose, ref, watch } from "vue";
import { brand } from "@harness/brand";
import { UiModelSelectionService } from "@harness/model-selection/ui";
import { UiScratchWorkspaceService } from "@harness/scratch-workspace/ui";
import { UiCommandsService } from "@harness/ui-commands";
import { useOptionalService, useService } from "@harness/ui-di";
import { UiNotificationService } from "@harness/ui-notifications";
import { UiSessionLauncherService } from "@harness/ui-session-launcher";
import { UiSettingsService } from "@harness/ui-settings";
import { UiTabsService } from "@harness/ui-tabs";
import { UiPrimarySidebarService } from "@harness/ui-primary-sidebar";
import { UiWorkspaceManagerService, type Workspace } from "@harness/ui-workspace";
import type { WorkspaceId } from "@harness/workspace-catalog/types";
import ChatWelcome from "./ChatWelcome.vue";

const props = defineProps<{
  readonly workspaceId?: WorkspaceId;
}>();

const primarySidebar = useOptionalService(UiPrimarySidebarService);
const tabs = useService(UiTabsService);
const settings = useOptionalService(UiSettingsService);
const commands = useOptionalService(UiCommandsService);
const scratchWorkspace = useOptionalService(UiScratchWorkspaceService);
const notifications = useOptionalService(UiNotificationService);
const modelSelection = useService(UiModelSelectionService);
const launcher = useService(UiSessionLauncherService);
const workspaceService = useService(UiWorkspaceManagerService);

const createWorkspaceAction = computed(() => {
  if (commands?.has("create-workspace")) return () => commands.execute("create-workspace");
  const fallback = primarySidebar
    ?.panels()
    .find((panel) => panel.id === "sessions")
    ?.titleActions?.find((item) => item.id === "open-folder-as-workspace");
  return fallback && "run" in fallback ? fallback.run : undefined;
});

const modelsResolved = ref(modelSelection.models.value.length > 0);
if (!modelsResolved.value) {
  void modelSelection.ensureModels().finally(() => {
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
const workspaceHosts = computed(() => Object.fromEntries(
  workspaceService.workspaces.value.flatMap((workspace) => {
    const host = workspaceService.getRemoteInfo(workspace.id)?.name;
    return host ? [[workspace.id, host]] : [];
  }),
));
const startingConversation = ref(false);
let startRequest = 0;
onScopeDispose(() => { startRequest++; });

function cancelStart() {
  startRequest++;
  startingConversation.value = false;
}

async function startConversation(workspaceId?: WorkspaceId) {
  if (workspaceId === "default" && startingConversation.value) return;
  cancelStart();
  const request = startRequest;
  if (workspaceId === "default" && scratchWorkspace) {
    startingConversation.value = true;
    try {
      workspaceId = brand<WorkspaceId>((await scratchWorkspace.ensure()).id);
      if (request !== startRequest) return;
    } catch (error) {
      if (request === startRequest) {
        notifications?.error(error instanceof Error ? error.message : "Could not create a Scratch conversation");
      }
      return;
    } finally {
      if (request === startRequest) startingConversation.value = false;
    }
  }
  if (workspaceId && workspaceId !== "default") {
    workspaceService.activeWorkspaceId.value = workspaceId;
  }
  const targetWorkspaceId =
    workspaceId ?? props.workspaceId ?? workspaceService.currentWorkspace.value?.id;
  launcher.openDraft(targetWorkspaceId);
}

function openWorkspace(workspace: Workspace) {
  cancelStart();
  workspaceService.activeWorkspaceId.value = workspace.id;
  tabs.openPrimary("workspace", workspace.id);
}

function openProviders() {
  cancelStart();
  settings?.open("providers");
}

function createWorkspace() {
  cancelStart();
  return createWorkspaceAction.value?.();
}
</script>

<template>
  <ChatWelcome
    :workspaces="workspaceService.workspaces.value"
    :active-workspace-id="workspaceService.currentWorkspace.value?.id"
    :workspace-hosts="workspaceHosts"
    :starting-conversation="startingConversation"
    :loading-workspaces="!workspaceService.synced.value"
    :has-provider="hasProvider"
    :can-create-workspace="Boolean(createWorkspaceAction)"
    :can-open-providers="Boolean(settings)"
    @new-conversation="startConversation"
    @create-workspace="createWorkspace"
    @open-workspace="openWorkspace"
    @open-providers="openProviders"
  />
</template>
