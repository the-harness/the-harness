<script setup lang="ts">
import { computed } from "vue";
import { ChatWelcomeRow } from "@harness/chat-welcome";
import { UiSessionDigestService } from "@harness/session-digest/ui";
import type { SessionId } from "@harness/session-manager/types";
import { useOptionalService } from "@harness/ui-di";
import { UiWorkspaceManagerService } from "@harness/ui-workspace";

const props = defineProps<{
  readonly sessionId: SessionId;
}>();

const digests = useOptionalService(UiSessionDigestService);
const workspaces = useOptionalService(UiWorkspaceManagerService);

const workspace = computed(() => {
  if (!workspaces) return undefined;
  const workspaceId = digests?.workspaceId(props.sessionId);
  return (workspaceId && workspaces.getWorkspace(workspaceId)) || workspaces.currentWorkspace.value;
});

function formatExecutorLabel(executorId: string | undefined): string {
  if (executorId === undefined) return "Local";
  const current = workspace.value;
  if (current) {
    const remote = workspaces?.getRemoteInfo(current.id);
    if (remote?.name && current.executors.length === 1) return remote.name;
  }
  return executorId.replace(/^ssh:/, "");
}

const rows = computed(() => {
  const current = workspace.value;
  if (!current) return [];
  const list: Array<{
    readonly key: string;
    readonly icon: string;
    readonly label: string;
    readonly value: string;
    readonly title: string;
  }> = [];

  for (const exec of current.executors) {
    const isLocal = exec.executorId === undefined;
    const execLabel = formatExecutorLabel(exec.executorId);
    const icon = isLocal ? "i-codicon-folder-library" : "i-codicon-remote";
    if (exec.folders.length === 0) {
      list.push({
        key: `${exec.executorId ?? "local"}:empty`,
        icon,
        label: execLabel,
        value: "No folders",
        title: `${current.name} (${execLabel})`,
      });
      continue;
    }
    for (const folder of exec.folders) {
      list.push({
        key: `${exec.executorId ?? "local"}:${folder.display}`,
        icon,
        label: execLabel,
        value: folder.display,
        title: `${execLabel}: ${folder.display}`,
      });
    }
  }
  return list;
});
</script>

<template>
  <ChatWelcomeRow
    v-for="row in rows"
    :key="row.key"
    :icon="row.icon"
    :label="row.label"
    :value="row.value"
    :title="row.title"
  />
  <slot />
</template>
