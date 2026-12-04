<script setup lang="ts">
import { ChatPanel } from "@harness/ui-chat";
import { useOptionalService, useService } from "@harness/ui-di";
import { UiSessionLauncherService } from "@harness/ui-session-launcher";
import { UiSessionsService } from "@harness/ui-sessions";
import { TabContext } from "@harness/ui-workbench";
import { UiWorkspaceService } from "@harness/ui-workspace";
import { computed } from "vue";
import ChatWelcomeHost from "../components/ChatWelcomeHost.vue";

const props = defineProps<{ readonly sessionId?: string }>();

const { primaryChat } = useService(UiSessionLauncherService);
const sessions = useService(UiSessionsService);
const workspaceService = useService(UiWorkspaceService);
const tab = useOptionalService(TabContext)?.tab;

const tabSessionId = computed(() => {
  if (props.sessionId) return props.sessionId;
  const descriptor = tab?.descriptor;
  if (descriptor && "sessionId" in descriptor && typeof descriptor.sessionId === "string") {
    return descriptor.sessionId;
  }
  return undefined;
});

const current = computed(() =>
  tabSessionId.value
    ? sessions.sessions.value.find(({ id }) => id === tabSessionId.value)
    : sessions.current.value,
);

const sessionWorkspace = computed(() =>
  current.value
    ? (workspaceService.getWorkspace(current.value.workspaceId) ??
      workspaceService.currentWorkspace.value)
    : workspaceService.currentWorkspace.value,
);
</script>

<template>
  <ChatPanel ref="primaryChat" :session-id="sessionId">
    <template #welcome>
      <ChatWelcomeHost :workspace-id="sessionWorkspace?.id" />
    </template>
  </ChatPanel>
</template>
