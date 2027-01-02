<!-- UI reference skill: vscode-ui; revision: 4378eb0b965339a354d357fcb5ae33d2e10bf20e; components: Banner, Button, IconButton. Adaptation: compact toolbar notification badge with floating popover card, worker actions, dismissal and submission lifecycle. -->
<!-- Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT License. -->
<script setup lang="ts">
import { computed, effectScope, nextTick, onBeforeUnmount, reactive, ref, watch } from "vue";
import { useService } from "@harness/ui-di";
import { UiComposerService } from "@harness/chat-composer/ui";
import { UiChatManagerService } from "@harness/ui-chat-manager";
import { IconButton } from "@harness/ui-components-base";
import { ExtensionHostClientService } from "../client.ts";

const props = defineProps<{ sessionId?: string }>();
const client = useService(ExtensionHostClientService);
const chats = useService(UiChatManagerService);
const pending = reactive(new Set<string>());
const errors = reactive(new Map<string, string>());
const badgeEl = ref<HTMLButtonElement>();
const popoverEl = ref<HTMLElement>();
const open = ref(false);
const popoverStyle = ref<Record<string, string>>({});
let returnFocus: HTMLElement | undefined;

const notifications = computed(() =>
  props.sessionId
    ? [...client.chatInputNotifications.values()].filter(
        (item) => !item.sessionTypes || item.sessionTypes.includes("local"),
      )
    : [],
);

const maxSeverity = computed(() =>
  notifications.value.reduce((max, item) => Math.max(max, item.severity ?? 0), 0),
);

function updatePopoverPosition() {
  const rect = badgeEl.value?.getBoundingClientRect();
  if (!rect) return;
  const bottom = Math.max(8, window.innerHeight - rect.top + 6);
  const right = Math.max(8, window.innerWidth - rect.right);
  const maxHeight = Math.max(120, Math.min(340, rect.top - 16));
  popoverStyle.value = {
    position: "fixed",
    bottom: `${bottom}px`,
    right: `${right}px`,
    maxHeight: `${maxHeight}px`,
  };
}

function onDocumentPointerDown(event: PointerEvent) {
  if (!open.value) return;
  const target = event.target;
  if (target instanceof Node && (badgeEl.value?.contains(target) || popoverEl.value?.contains(target))) {
    return;
  }
  open.value = false;
}

function onDocumentKeyDown(event: KeyboardEvent) {
  if (open.value && event.key === "Escape") {
    event.preventDefault();
    open.value = false;
  }
}

watch(open, (isOpen) => {
  if (typeof document === "undefined") return;
  if (isOpen) {
    updatePopoverPosition();
    document.addEventListener("pointerdown", onDocumentPointerDown, true);
    document.addEventListener("keydown", onDocumentKeyDown);
    window.addEventListener("resize", updatePopoverPosition);
    window.addEventListener("scroll", updatePopoverPosition, true);
  } else {
    document.removeEventListener("pointerdown", onDocumentPointerDown, true);
    document.removeEventListener("keydown", onDocumentKeyDown);
    window.removeEventListener("resize", updatePopoverPosition);
    window.removeEventListener("scroll", updatePopoverPosition, true);
  }
});

onBeforeUnmount(() => {
  if (typeof document === "undefined") return;
  document.removeEventListener("pointerdown", onDocumentPointerDown, true);
  document.removeEventListener("keydown", onDocumentKeyDown);
  window.removeEventListener("resize", updatePopoverPosition);
  window.removeEventListener("scroll", updatePopoverPosition, true);
});

async function run(key: string, action: () => Promise<void>) {
  if (pending.has(key)) return;
  const previousFocus = document.activeElement;
  pending.add(key);
  errors.delete(key);
  try {
    await action();
  } catch (error) {
    errors.set(key, error instanceof Error ? error.message : String(error));
  } finally {
    pending.delete(key);
    await nextTick();
    if (document.activeElement === document.body && previousFocus instanceof HTMLElement) {
      const target = previousFocus.isConnected
        ? previousFocus
        : popoverEl.value?.querySelector<HTMLElement>("button:not(:disabled)") ?? badgeEl.value ?? returnFocus;
      if (target?.isConnected) target.focus({ preventScroll: true });
    }
  }
}

function onFocusIn(event: FocusEvent) {
  if (event.relatedTarget instanceof HTMLElement && event.relatedTarget !== document.body &&
      !popoverEl.value?.contains(event.relatedTarget)) returnFocus = event.relatedTarget;
}

watch(
  () => props.sessionId,
  (sessionId, _previous, onCleanup) => {
    if (!sessionId) return;
    const hooks = effectScope();
    onCleanup(() => hooks.stop());
    hooks.run(() => {
      chats.scope(sessionId).get(UiComposerService).hooks.submit.use(async (_, next) => {
        const sent = await next();
        if (sent) {
          for (const item of notifications.value)
            if (item.autoDismissOnMessage) {
              void client
                .dismissChatInputNotification(item.key, true)
                .catch((error) =>
                  errors.set(item.key, error instanceof Error ? error.message : String(error)),
                );
            }
        }
        return sent;
      });
    });
  },
  { immediate: true },
);
watch(
  () => [...client.chatInputNotifications.keys()],
  (keys) => {
    for (const key of errors.keys()) if (!keys.includes(key)) errors.delete(key);
  },
);
</script>

<template>
  <div v-if="notifications.length" class="chat-notifications-anchor">
    <button
      ref="badgeEl"
      type="button"
      class="chat-notifications-badge"
      :class="{ active: open, warning: maxSeverity === 1, error: maxSeverity === 2 }"
      aria-label="Toggle chat notifications"
      :aria-expanded="open"
      aria-haspopup="dialog"
      :title="`Chat notifications (${notifications.length})`"
      @click="open = !open"
    >
      <span
        class="badge-icon"
        :class="
          maxSeverity === 2
            ? 'i-codicon-error'
            : maxSeverity === 1
              ? 'i-codicon-warning'
              : 'i-codicon-info'
        "
        aria-hidden="true"
      />
      <span class="badge-count">{{ notifications.length }}</span>
    </button>
    <Teleport to="body">
      <div
        v-if="open"
        ref="popoverEl"
        class="chat-notifications-popover"
        :style="popoverStyle"
        @focusin="onFocusIn"
      >
        <div class="chat-notifications-header">
          <span>Notifications</span>
          <button
            type="button"
            class="chat-notifications-close"
            aria-label="Close notifications"
            @click="open = false"
          >
            <span class="i-codicon-close" aria-hidden="true" />
          </button>
        </div>
        <div class="chat-input-notifications">
          <div
            v-for="item in notifications"
            :key="item.key"
            class="chat-input-notification"
            :class="{ warning: item.severity === 1, error: item.severity === 2 }"
            :role="item.severity === 2 ? 'alert' : 'status'"
            aria-label="Chat input notification"
          >
            <span
              class="notification-icon"
              :class="
                item.severity === 2
                  ? 'i-codicon-error'
                  : item.severity === 1
                    ? 'i-codicon-warning'
                    : 'i-codicon-info'
              "
              aria-hidden="true"
            />
            <div class="notification-content">
              <div class="notification-message">{{ item.message }}</div>
              <div v-if="item.description" class="notification-description">{{ item.description }}</div>
              <div v-if="item.actions.length" class="notification-actions">
                <button
                  v-for="(action, index) in item.actions"
                  :key="index"
                  type="button"
                  :disabled="pending.has(item.key)"
                  @click="run(item.key, () => client.runChatInputAction(item.key, index))"
                >
                  {{ action.label }}
                </button>
              </div>
              <div v-if="errors.has(item.key)" role="alert" class="notification-error">
                {{ errors.get(item.key) }}
              </div>
            </div>
            <IconButton
              v-if="item.dismissible"
              icon="i-codicon-close"
              label="Dismiss notification"
              :disabled="pending.has(item.key)"
              @click="run(item.key, () => client.dismissChatInputNotification(item.key))"
            />
          </div>
        </div>
      </div>
    </Teleport>
  </div>
  <slot />
</template>

<style scoped>
.chat-notifications-anchor {
  position: relative;
  display: inline-flex;
  align-items: center;
}

.chat-notifications-badge {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 22px;
  padding: 0 7px;
  border: 1px solid var(--border);
  border-radius: 11px;
  background: var(--surface);
  color: var(--muted);
  font-size: 11px;
  line-height: 1;
  cursor: pointer;
}

.chat-notifications-badge:hover,
.chat-notifications-badge.active {
  background: var(--hover);
  color: var(--fg);
  border-color: var(--control-border, var(--border));
}

.chat-notifications-badge:focus-visible {
  outline: 1px solid var(--selection-border, var(--accent));
  outline-offset: -1px;
}

.chat-notifications-badge .badge-icon {
  color: var(--accent);
}

.chat-notifications-badge.warning .badge-icon {
  color: var(--warning-fg, var(--modified));
}

.chat-notifications-badge.error .badge-icon {
  color: var(--red);
}

.badge-count {
  font-variant-numeric: tabular-nums;
}

.chat-notifications-popover {
  position: fixed;
  z-index: 2500;
  width: min(360px, calc(100vw - 24px));
  overflow-y: auto;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--raised, var(--surface));
  color: var(--fg);
  box-shadow: 0 6px 20px var(--shadow, rgba(0, 0, 0, 0.25));
  font-size: 12px;
  line-height: 18px;
}

.chat-notifications-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 6px 8px 6px 10px;
  border-bottom: 1px solid var(--border);
  color: var(--muted);
  font-size: 11px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.03em;
}

.chat-notifications-close {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  padding: 0;
  border: 0;
  border-radius: 3px;
  background: transparent;
  color: var(--muted);
  cursor: pointer;
}

.chat-notifications-close:hover {
  background: var(--hover);
  color: var(--fg);
}

.chat-input-notifications {
  display: flex;
  flex-direction: column;
}

.chat-input-notification {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 8px 10px;
  color: var(--fg);
  font-size: 12px;
  line-height: 18px;
}

.chat-input-notification + .chat-input-notification {
  border-top: 1px solid var(--border);
}

.notification-icon {
  flex: none;
  margin-top: 2px;
  color: var(--accent);
}

.warning .notification-icon {
  color: var(--warning-fg, var(--modified));
}

.error .notification-icon,
.notification-error {
  color: var(--red);
}

.notification-content {
  flex: 1;
  min-width: 0;
  overflow-wrap: anywhere;
  user-select: text;
  -webkit-user-select: text;
}

.notification-description {
  color: var(--muted);
}

.notification-message,
.notification-description {
  white-space: pre-wrap;
}

.notification-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 6px;
}

.notification-actions button {
  padding: 3px 8px;
  border: 1px solid var(--control-border);
  border-radius: 4px;
  background: var(--surface);
  color: var(--fg);
  font-size: 12px;
  line-height: 16px;
  cursor: pointer;
}

.notification-actions button:hover {
  background: var(--hover);
}

.notification-actions button:disabled {
  opacity: 0.5;
  cursor: default;
}

.notification-actions button:focus-visible {
  outline: 1px solid var(--accent);
  outline-offset: 2px;
}
</style>
