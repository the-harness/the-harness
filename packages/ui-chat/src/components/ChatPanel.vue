<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, shallowRef, watch } from "vue";
import { brand } from "@harness/brand";
import { UserMessage, type Message, type MessageId } from "@harness/llm";
import type { SessionId } from "@harness/session-manager/types";
import { UiSessionDigestService } from "@harness/session-digest/ui";
import { UiSessionManagerService } from "@harness/session-manager/ui";
import { RunningSessionStatus, UiSessionStatusService } from "@harness/session-status/ui";
import { sessionTitleField, UiSessionTitleService } from "@harness/session-title/ui";
import { UiChatControlService } from "@harness/chat-control/ui";
import { UiChatManagerService } from "@harness/ui-chat-manager";
import { ChatTranscript, UiChatTranscriptService } from "@harness/chat-transcript/ui";
import { ChatEmptyState } from "@harness/chat-welcome";
import { ContextMenu } from "@harness/ui-components-base";
import { ChatComposer, UiComposerService } from "@harness/chat-composer/ui";
import { UiComposerHistoryService } from "@harness/ui-composer-history";
import { ScopeProvider, useOptionalService, useService } from "@harness/ui-di";
import { UiNotificationService } from "@harness/ui-notifications";
import { TabContext, UiTabsService } from "@harness/ui-tabs";
import {
  AskUserCard,
  UiInteractionService,
  UserInputInteraction,
  type InteractionResult,
} from "@harness/user-interaction/ui";
import { createChatMenu, UiChatMenuService, type ChatMenuContext } from "../menus.ts";

const props = defineProps<{
  readonly sessionId?: SessionId;
}>();

const sessions = useService(UiSessionManagerService);
const digests = useOptionalService(UiSessionDigestService);
const sessionTitles = useOptionalService(UiSessionTitleService);
const notifications = useService(UiNotificationService);
const chatManager = useService(UiChatManagerService);
const sessionStatus = useOptionalService(UiSessionStatusService);
const interaction = useOptionalService(UiInteractionService);
const tab = useOptionalService(TabContext)?.tab;
const tabs = useOptionalService(UiTabsService);

const tabSessionId = computed(() => {
  if (props.sessionId) return props.sessionId;
  const descriptor = tab?.descriptor;
  if (descriptor && "sessionId" in descriptor && typeof descriptor.sessionId === "string") {
    return brand<SessionId>(descriptor.sessionId);
  }
  return undefined;
});

const current = computed(() => {
  const id = tabSessionId.value ?? sessions.activeId.value;
  return id ? { id } : undefined;
});

const activeScope = computed(() =>
  current.value ? chatManager.scope(current.value.id) : undefined,
);
const activeChatControl = computed(() => activeScope.value?.getOptional(UiChatControlService));
const activeTranscript = computed(() => activeScope.value?.getOptional(UiChatTranscriptService));
const activeComposer = computed(() => activeScope.value?.getOptional(UiComposerService));
const activeComposerHistory = computed(() =>
  activeScope.value?.getOptional(UiComposerHistoryService),
);
const isPanelVisible = computed(() =>
  Boolean(tab && tabs?.groups.value.some((group) => group.activeTabId === tab.tabId)),
);
const isActiveTab = computed(
  () =>
    !!tab &&
    !!tabs?.groups.value.some((group) => group.isActive && group.activeTabId === tab.tabId),
);
const isPrimaryPanelActive = computed(() => Boolean(tab?.primary && isActiveTab.value));

function acknowledgeSession(id: SessionId | undefined) {
  if (!id || !sessionStatus) return;
  const status = sessionStatus.get(id);
  if (!status || status instanceof RunningSessionStatus) return;
  sessionStatus.acknowledge(id);
}

watch(
  () => current.value?.id,
  (next, previous, onCleanup) => {
    acknowledgeSession(previous);
    if (next) onCleanup(chatManager.retain(next));
  },
  { immediate: true },
);

if (tabs) {
  watch(
    isPanelVisible,
    (visible, wasVisible) => {
      if (visible) void activeTranscript.value?.loadHistory();
      else if (wasVisible) acknowledgeSession(current.value?.id);
    },
    { immediate: true },
  );
}

if ((!tab || tab.primary) && tabs) {
  watch(
    isPrimaryPanelActive,
    (active, wasActive) => {
      if (!active || wasActive !== false) return;
      void nextTick(() => {
        const panel = panelRef.value;
        if (!isPrimaryPanelActive.value || !panel?.isConnected || panel.closest("[inert]")) return;
        const activeEl = document.activeElement;
        if (
          activeEl instanceof HTMLElement &&
          (panel.contains(activeEl) || activeEl.closest('[role="dialog"]'))
        ) {
          return;
        }
        composerRef.value?.focus();
      });
    },
    { flush: "post" },
  );
}

onBeforeUnmount(() => {
  acknowledgeSession(current.value?.id);
});

const userInput = computed(() => {
  const sessionId = current.value?.id;
  if (!sessionId || !interaction) return;
  for (const { id, request } of interaction.get(sessionId)) {
    if (request instanceof UserInputInteraction) {
      return {
        id,
        request,
        resolve: (result: InteractionResult) => interaction.resolve(id, result),
      };
    }
  }
});

const chatNotice = computed(
  () => activeChatControl.value?.notice.value || activeComposer.value?.notice.value || "",
);
const isSessionRunning = computed(() => Boolean(activeChatControl.value?.isRunning.value));
const hasSessionTitle = computed(() => {
  const id = current.value?.id;
  if (!id) return false;
  if (!digests) return Boolean(sessionTitles?.title(id));
  return Boolean(digests.get(id).get(sessionTitleField) ?? digests.label(id));
});

const isTranscriptEmpty = computed(() => {
  if (isSessionRunning.value || chatNotice.value) return false;
  const transcript = activeTranscript.value;
  if (!transcript) return true;
  return transcript.messages.value.length === 0 && !transcript.hasMoreMessages();
});
const runningStep = computed(() => {
  const id = current.value?.id;
  if (!id || !sessionStatus) return undefined;
  const status = sessionStatus.get(id);
  return status instanceof RunningSessionStatus ? status.step : undefined;
});

const panelRef = ref<HTMLElement>();
const transcriptRef = ref<InstanceType<typeof ChatTranscript>>();
const composerRef = ref<InstanceType<typeof ChatComposer>>();

const chatMenu = useOptionalService(UiChatMenuService)?.menu ?? createChatMenu();
const messageMenu = ref<InstanceType<typeof ContextMenu>>();
const messageMenuOpen = ref(false);
let messageMenuReturnFocus: HTMLElement | undefined;

function rememberMessageMenuFocus(event: PointerEvent) {
  if (event.button === 2) {
    messageMenuReturnFocus =
      document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
  }
}

const menuTarget = shallowRef<{
  sessionId: SessionId;
  context: Pick<ChatMenuContext, "selection" | "link"> & {
    messageId?: MessageId;
    inputId?: string;
  };
  element: HTMLElement;
  link?: HTMLAnchorElement;
}>();

const messageMenuGroups = computed(() => {
  const target = menuTarget.value;
  const composer = composerRef.value;
  const transcript = transcriptRef.value;
  if (!target || target.sessionId !== current.value?.id || !composer || !transcript) return [];
  const { inputId, messageId } = target.context;
  const entry =
    inputId === undefined
      ? undefined
      : composer.flatQueueItems.find(({ item }) => item.id === inputId);
  const message =
    messageId === undefined
      ? undefined
      : transcript.visibleMessages.find((item) => item.message.id === messageId)?.message;
  if ((inputId !== undefined && !entry) || (messageId !== undefined && !message)) return [];
  return chatMenu.resolve({
    sessionId: target.sessionId,
    messages: transcript.messages,
    message,
    input: entry?.item,
    queueTurnActions: entry && composer.turnActions(entry.item.id),
    selection: target.context.selection,
    link: target.context.link,
    canEdit: composer.canEdit,
    canReuse: composer.canReuse,
    edit: () => {
      if (entry) void composer.startEditing(entry.item);
    },
    remove: async () => {
      if (entry) await composer.removeQueueItem(entry.item.id);
    },
    openLink: () => target.link?.click(),
    reuse: () => {
      if (message instanceof UserMessage) composer.reuseMessage(message);
    },
    selectAll: () => {
      const range = document.createRange();
      range.selectNodeContents(target.element);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
    },
  });
});

async function openMessageMenu(
  message: Message | undefined,
  event: MouseEvent | KeyboardEvent,
  inputId?: string,
) {
  if (
    event.defaultPrevented ||
    (event instanceof KeyboardEvent &&
      (event.isComposing ||
        event.keyCode === 229 ||
        (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10"))))
  ) {
    return;
  }
  const target = event.target;
  const element = event.currentTarget;
  const sessionId = current.value?.id;
  if (!sessionId || !(target instanceof HTMLElement) || !(element instanceof HTMLElement)) return;
  if (
    target.closest('input, textarea, [contenteditable="true"], img, .prompt-image, .md-code-block')
  ) {
    return;
  }
  const selection = window.getSelection();
  const link = target.closest<HTMLAnchorElement>("a[href]") ?? undefined;
  menuTarget.value = {
    sessionId,
    element,
    link,
    context: {
      messageId: message?.id,
      inputId,
      selection:
        selection?.anchorNode && element.contains(selection.anchorNode) ? selection.toString() : "",
      link: link?.href,
    },
  };
  event.preventDefault();
  event.stopPropagation();
  const anchor = event instanceof KeyboardEvent ? target : event.type === "click" ? element : event;
  const returnFocus =
    anchor instanceof HTMLElement
      ? anchor
      : messageMenuReturnFocus?.isConnected && messageMenuReturnFocus !== document.body
        ? messageMenuReturnFocus
        : element;
  messageMenuReturnFocus = undefined;
  await nextTick();
  messageMenu.value?.show(anchor, returnFocus);
}

function onDrop(event: DragEvent) {
  if (current.value && event.dataTransfer?.files.length) {
    event.preventDefault();
    composerRef.value?.addFiles(Array.from(event.dataTransfer.files));
    return;
  }
  event.preventDefault();
}

function onPanelClick(event: MouseEvent) {
  if (event.button !== 0 || event.defaultPrevented || event.detail > 1) return;
  const panel = panelRef.value;
  if (!current.value || !panel?.isConnected || panel.closest("[inert]")) return;
  const target = event.target;
  if (!(target instanceof Element) || target.closest(".composer-area, a, button, summary")) return;
  if (window.getSelection()?.isCollapsed === false) return;
  const active = document.activeElement;
  // Let clicks on interactive controls keep focus; redirect body/transcript clicks to the composer.
  if (
    active instanceof HTMLElement &&
    active !== document.body &&
    !active.matches(".dv-content-container, .transcript") &&
    (active.closest('[role="dialog"]') || panel.contains(active))
  ) {
    return;
  }
  composerRef.value?.focus();
}

function focusInput(options?: { atEnd?: boolean }) {
  composerRef.value?.focus(options);
}

defineExpose({ focus: focusInput });
</script>

<template>
  <section
    ref="panelRef"
    class="chat-panel panel-fill"
    :data-chat-tab-id="tab && !tab.primary ? tab.tabId : undefined"
    aria-label="Conversation"
    @pointerdown.capture="acknowledgeSession(current?.id)"
    @keydown.capture="acknowledgeSession(current?.id)"
    @click="onPanelClick"
    @dragover="$event.dataTransfer?.types.includes('Files') && $event.preventDefault()"
    @drop="onDrop"
  >
    <ContextMenu
      ref="messageMenu"
      v-model:open="messageMenuOpen"
      label="Message actions"
      :groups="messageMenuGroups"
      :on-error="() => notifications.error('The menu action could not be completed')"
    />
    <header v-if="current && hasSessionTitle" class="chat-heading">
      <h1>{{ sessionTitles?.title(current.id) || "New conversation" }}</h1>
    </header>

    <slot v-if="!current" name="welcome" :focus-input="focusInput" />
    <ScopeProvider v-else-if="activeScope && activeComposer" :key="current.id" :scope="activeScope">
      <div class="chat-transcript-host">
        <ChatTranscript
          ref="transcriptRef"
          :session-id="current.id"
          :notice="chatNotice"
          :queued-count="composerRef?.totalQueuedCount ?? 0"
          :is-running="isSessionRunning"
          :status-step="runningStep"
          :suppress-working="Boolean(userInput)"
          @message-contextmenu="(msg, ev) => openMessageMenu(msg, ev)"
          @remember-menu-focus="rememberMessageMenuFocus"
        />
        <div v-if="isTranscriptEmpty" class="chat-empty-overlay">
          <ChatEmptyState :session-id="current.id" />
        </div>
      </div>

      <ChatComposer
        ref="composerRef"
        :session-id="current.id"
        :is-active="isActiveTab"
        :composer-history="activeComposerHistory"
        :has-above-input="Boolean(userInput)"
        :menu-open="messageMenuOpen"
        @submit="transcriptRef?.scrollToBottom()"
        @queue-contextmenu="(item, ev) => openMessageMenu(undefined, ev, item.id)"
        @remember-menu-focus="rememberMessageMenuFocus"
      >
        <template #above-input>
          <AskUserCard
            v-if="userInput"
            :key="userInput.id"
            :request="userInput.request"
            :resolve="userInput.resolve"
          />
        </template>
      </ChatComposer>
    </ScopeProvider>
  </section>
</template>

<style scoped>
.chat-panel {
  background: var(--bg);
  container-type: size;
}

.chat-transcript-host {
  position: relative;
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

.chat-empty-overlay {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 14px;
  padding: 24px 18px 8%;
  text-align: center;
  user-select: none;
  pointer-events: none;
}

.chat-empty-overlay > :deep(*) {
  pointer-events: auto;
}

.chat-heading {
  display: flex;
  align-items: center;
  gap: 6px;
  min-height: 32px;
  padding: 4px 16px;
  border-bottom: 1px solid var(--border);
}

.chat-heading h1 {
  font-size: 12px;
  font-weight: 400;
  color: var(--strong);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

@container (max-width: 480px) {
  .chat-heading {
    padding: 4px 12px;
  }
}
</style>
