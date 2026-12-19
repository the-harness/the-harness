<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, shallowRef, watch } from "vue";
import { brand } from "@harness/brand";
import { UserMessage, type Message, type MessageId } from "@harness/llm";
import type { SessionId } from "@harness/session-manager/types";
import { UiSessionManagerService } from "@harness/session-manager/ui";
import { RunningSessionStatus, UiSessionStatusService } from "@harness/session-status/ui";
import { UiSessionTitleService } from "@harness/session-title/ui";
import { UiChatControlService } from "@harness/chat-control/ui";
import { UiChatManagerService } from "@harness/ui-chat-manager";
import { ChatTranscript, UiChatTranscriptService } from "@harness/chat-transcript/ui";
import { ContextMenu } from "@harness/ui-components-base";
import { ChatComposer, UiComposerService } from "@harness/chat-composer/ui";
import { UiComposerHistoryService } from "@harness/ui-composer-history";
import { ScopeProvider, useOptionalService, useService } from "@harness/ui-di";
import { UiNotificationService } from "@harness/ui-notifications";
import { TabContext, UiTabsService } from "@harness/ui-tabs";
import { AskUserCard, UiInteractionService, UserInputInteraction, type InteractionResult } from "@harness/user-interaction/ui";
import { createChatMenu, UiChatMenuService, type ChatMenuContext } from "../menus.ts";

const props = defineProps<{
  readonly sessionId?: SessionId;
}>();

const sessions = useService(UiSessionManagerService);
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

const current = computed(() =>
  tabSessionId.value
    ? sessions.sessions.value.find(({ id }) => id === tabSessionId.value)
    : sessions.current.value,
);

const activeScope = computed(() => (current.value ? chatManager.scope(current.value.id) : undefined));
const activeChatControl = computed(() => activeScope.value?.getOptional(UiChatControlService));
const activeTranscript = computed(() => activeScope.value?.getOptional(UiChatTranscriptService));
const activeComposer = computed(() => activeScope.value?.get(UiComposerService));
const activeComposerHistory = computed(() => activeScope.value?.get(UiComposerHistoryService));
const isActiveTab = computed(
  () => !!tab && !!tabs?.groups.value.some((group) => group.isActive && group.activeTabId === tab.tabId),
);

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

if (tab && tabs) {
  watch(
    () => tabs.groups.value.some((group) => group.activeTabId === tab.tabId),
    (visible, wasVisible) => {
      if (visible) void activeTranscript.value?.loadHistory();
      else if (wasVisible) acknowledgeSession(current.value?.id);
    },
    { immediate: true },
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
      return { id, request, resolve: (result: InteractionResult) => interaction.resolve(id, result) };
    }
  }
});

const chatNotice = computed(
  () => activeChatControl.value?.notice.value || activeComposer.value?.notice.value || "",
);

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
  context: Pick<ChatMenuContext, "selection" | "link"> & { messageId?: MessageId; inputId?: string };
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
    inputId === undefined ? undefined : composer.flatQueueItems.find(({ item }) => item.id === inputId);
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
  if (target.closest('input, textarea, [contenteditable="true"], img, .prompt-image, .md-code-block')) {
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
      selection: selection?.anchorNode && element.contains(selection.anchorNode) ? selection.toString() : "",
      link: link?.href,
    },
  };
  event.preventDefault();
  event.stopPropagation();
  const returnFocus =
    event instanceof KeyboardEvent
      ? target
      : messageMenuReturnFocus?.isConnected && messageMenuReturnFocus !== document.body
        ? messageMenuReturnFocus
        : element;
  messageMenuReturnFocus = undefined;
  await nextTick();
  messageMenu.value?.show(event instanceof MouseEvent ? event : target, returnFocus);
}

function onDrop(event: DragEvent) {
  if (current.value && event.dataTransfer?.files.length) {
    event.preventDefault();
    composerRef.value?.addFiles(Array.from(event.dataTransfer.files));
    return;
  }
  event.preventDefault();
}

function focusInput(options?: { atEnd?: boolean }) {
  composerRef.value?.focus(options);
}

defineExpose({ focus: focusInput });
</script>

<template>
  <section
    class="chat-panel panel-fill"
    :data-chat-tab-id="tab?.tabId"
    aria-label="Conversation"
    @pointerdown.capture="acknowledgeSession(current?.id)"
    @keydown.capture="acknowledgeSession(current?.id)"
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
    <header v-if="current" class="chat-heading">
      <h1>{{ sessionTitles?.title(current.id) || "New conversation" }}</h1>
    </header>

    <slot v-if="!current" name="welcome" :focus-input="focusInput" />
    <ScopeProvider v-else-if="activeScope" :key="current.id" :scope="activeScope">
      <ChatTranscript
        ref="transcriptRef"
        :session-id="current.id"
        :notice="chatNotice"
        :queued-count="composerRef?.totalQueuedCount ?? 0"
        @message-contextmenu="(msg, ev) => openMessageMenu(msg, ev)"
        @remember-menu-focus="rememberMessageMenuFocus"
      />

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
