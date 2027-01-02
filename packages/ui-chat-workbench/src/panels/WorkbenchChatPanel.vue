<script setup lang="ts">
import { brand } from "@harness/brand";
import { UiSessionDigestService } from "@harness/session-digest/ui";
import type { SessionId } from "@harness/session-manager/types";
import { UiSessionManagerService } from "@harness/session-manager/ui";
import { ChatPanel } from "@harness/ui-chat";
import { useOptionalService, useService } from "@harness/ui-di";
import { UiSessionLauncherService } from "@harness/ui-session-launcher";
import { TabContext } from "@harness/ui-tabs";
import { UiWorkspaceManagerService } from "@harness/ui-workspace";
import { computed } from "vue";
import ChatWelcomeHost from "../components/ChatWelcomeHost.vue";

const props = defineProps<{ readonly sessionId?: SessionId }>();

const { primaryChat } = useService(UiSessionLauncherService);
const sessions = useService(UiSessionManagerService);
const digests = useService(UiSessionDigestService);
const workspaceService = useService(UiWorkspaceManagerService);
const tab = useOptionalService(TabContext)?.tab;
const isPrimary = computed(() => Boolean(tab?.primary));

const setPrimaryChat = (el: unknown) => {
  if (isPrimary.value) {
    primaryChat.value = el as { focus(options?: { atEnd?: boolean }): void } | null;
  }
};

const tabSessionId = computed(() => {
  if (props.sessionId) return props.sessionId;
  const descriptor = tab?.descriptor;
  if (descriptor && "sessionId" in descriptor && typeof descriptor.sessionId === "string") {
    return brand<SessionId>(descriptor.sessionId);
  }
  return undefined;
});

const currentId = computed(() => tabSessionId.value ?? sessions.activeId.value);

const sessionWorkspace = computed(() =>
  currentId.value
    ? (workspaceService.getWorkspace(digests.workspaceId(currentId.value)) ??
      workspaceService.currentWorkspace.value)
    : workspaceService.currentWorkspace.value,
);
</script>

<template>
  <ChatPanel :ref="isPrimary ? setPrimaryChat : undefined" :session-id="tabSessionId">
    <template v-if="isPrimary" #welcome>
      <ChatWelcomeHost :workspace-id="sessionWorkspace?.id" />
    </template>
  </ChatPanel>
</template>
