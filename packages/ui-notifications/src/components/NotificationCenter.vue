<!-- UI reference skill: vscode-ui; revision: 4378eb0b965339a354d357fcb5ae33d2e10bf20e; components: NotificationToasts, NotificationsList, Dialog, ButtonBar. Adaptation: toast container, row geometry, and icon/message/action alignment from NotificationToasts/NotificationsList; platform button order from VS Code 1f8d8b21a2e98baccf533e6f453156b0a323ea84 dialog.ts, retaining original action indices and cancel-first focus; modal icon, message alignment, and action spacing from Dialog; secondary "Don't Show Again" action for notifications with a notificationId matching VS Code's neverShowAgain pattern. -->
<!-- Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT License. -->
<script setup lang="ts">
import { Button, ContextMenu } from "@harness/ui-components-base";
import {
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogOverlay,
  AlertDialogPortal,
  AlertDialogRoot,
  AlertDialogTitle,
} from "reka-ui";
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { UiNotificationService, type NotificationOptions, type NotificationSeverity } from "../index.ts";

const props = defineProps<{ notifications: UiNotificationService }>();
type ToastPrompt = UiNotificationService["prompts"]["value"][number];

const toasts = computed(() =>
  props.notifications.prompts.value.filter((prompt) => !prompt.modal).reverse().slice(0, 3),
);
const dialogs = computed(() =>
  props.notifications.prompts.value.filter((prompt) => prompt.modal).slice(0, 1),
);
const icons: Record<NotificationSeverity, string> = {
  success: "i-codicon-check",
  info: "i-codicon-info",
  warning: "i-codicon-warning",
  error: "i-codicon-error",
};
const primaryOnRight = /Mac|Linux|iPhone|iPad|iPod/.test(navigator.platform);

const expandedIds = ref(new Set<number>());
const overflowingIds = ref(new Set<number>());
const toastEls = new Map<number, HTMLElement>();
const messageEls = new Map<number, HTMLElement>();
const timers = new Map<number, ReturnType<typeof setTimeout>>();
const mouseOver = new Set<number>();
const openMenuIds = new Set<number>();
const waitingForWindowFocus = new Set<number>();
let toastReturnFocus: HTMLElement | undefined;

function bindToastEl(id: number, el: unknown) {
  if (el instanceof HTMLElement) toastEls.set(id, el);
  else toastEls.delete(id);
}

function bindMessageEl(id: number, el: unknown) {
  if (el instanceof HTMLElement) messageEls.set(id, el);
  else messageEls.delete(id);
}

function hasActions(prompt: ToastPrompt) {
  return prompt.actions.length > 0 || Boolean(prompt.notificationId);
}

function isExpanded(prompt: ToastPrompt) {
  return hasActions(prompt) || expandedIds.value.has(prompt.id);
}

function isSticky(prompt: ToastPrompt) {
  return (
    (prompt.actions.length > 0 && prompt.severity === "error") ||
    (!hasActions(prompt) && expandedIds.value.has(prompt.id)) ||
    (prompt.durationMs ?? 0) <= 0
  );
}

function canToggle(prompt: ToastPrompt) {
  return (
    !hasActions(prompt) &&
    (isExpanded(prompt) ||
      Boolean(prompt.detail) ||
      /[\r\n]/.test(prompt.message) ||
      overflowingIds.value.has(prompt.id))
  );
}

async function toggleExpand(prompt: ToastPrompt) {
  const previousFocus = document.activeElement;
  const next = new Set(expandedIds.value);
  if (next.has(prompt.id)) next.delete(prompt.id);
  else next.add(prompt.id);
  expandedIds.value = next;
  schedulePurge(prompt);
  await nextTick();
  measureOverflow();
  await nextTick();
  if (previousFocus instanceof HTMLElement && !previousFocus.isConnected && document.activeElement === document.body) {
    toastEls.get(prompt.id)?.focus({ preventScroll: true });
  }
}

function hasToastFocus(id: number) {
  const el = toastEls.get(id);
  return !!el && el.contains(document.activeElement);
}

function onToastFocusIn(event: FocusEvent) {
  const previous = event.relatedTarget;
  if (
    previous instanceof HTMLElement &&
    previous !== document.body &&
    !previous.closest(".ui-notification-stack, [role='menu']")
  ) {
    toastReturnFocus = previous;
  }
}

function clearToastState(id: number) {
  clearTimeout(timers.get(id));
  timers.delete(id);
  mouseOver.delete(id);
  openMenuIds.delete(id);
  waitingForWindowFocus.delete(id);
}

function schedulePurge(prompt: ToastPrompt, resumeAfterDialog = false) {
  clearTimeout(timers.get(prompt.id));
  timers.delete(prompt.id);
  waitingForWindowFocus.delete(prompt.id);
  const duration = prompt.durationMs ?? 0;
  if (duration <= 0 || isSticky(prompt) || dialogs.value.length > 0 || openMenuIds.has(prompt.id)) return;
  timers.set(
    prompt.id,
    setTimeout(() => {
      timers.delete(prompt.id);
      if (!toasts.value.some((item) => item.id === prompt.id)) return;
      if (!document.hasFocus()) {
        waitingForWindowFocus.add(prompt.id);
      } else if (document.activeElement?.closest('[role="dialog"], [role="alertdialog"]')) {
        schedulePurge(prompt, true);
      } else if (
        resumeAfterDialog || dialogs.value.length > 0 || isSticky(prompt) ||
        mouseOver.has(prompt.id) || hasToastFocus(prompt.id)
      ) {
        schedulePurge(prompt);
      } else {
        prompt.finish();
      }
    }, duration),
  );
}

function onToastMouseLeave(prompt: ToastPrompt) {
  mouseOver.delete(prompt.id);
  schedulePurge(prompt);
}

function onToastMenuOpen(prompt: ToastPrompt, open: boolean) {
  if (open) openMenuIds.add(prompt.id);
  else openMenuIds.delete(prompt.id);
  schedulePurge(prompt);
}

function onToastFocusOut(prompt: ToastPrompt, event: FocusEvent) {
  const el = toastEls.get(prompt.id);
  if (el && event.relatedTarget instanceof Node && el.contains(event.relatedTarget)) return;
  schedulePurge(prompt);
}

function onMiddleMouseUp(event: MouseEvent) {
  if (event.button !== 1) return;
  event.preventDefault();
  event.stopPropagation();
}

function onMiddleAuxClick(prompt: ToastPrompt, event: MouseEvent) {
  if (event.button !== 1) return;
  event.preventDefault();
  event.stopPropagation();
  prompt.finish();
}

function measureOverflow() {
  const next = new Set<number>();
  for (const prompt of toasts.value) {
    if (isExpanded(prompt)) continue;
    const el = messageEls.get(prompt.id);
    if (el && el.scrollWidth > el.clientWidth) next.add(prompt.id);
  }
  overflowingIds.value = next;
}

function onStackKeydown(event: KeyboardEvent) {
  if (event.defaultPrevented || event.isComposing || event.keyCode === 229 ||
      event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  const target = event.target as HTMLElement | null;
  if (!target) return;
  if (onActionKeydown(event)) return;
  const ordered = toasts.value.map((item) => toastEls.get(item.id)).filter(Boolean) as HTMLElement[];
  if (!ordered.length) return;
  const current = ordered.findIndex((el) => el === target || el.contains(target));
  let nextIndex = -1;
  if (event.key === "ArrowDown" && current >= 0) nextIndex = Math.min(ordered.length - 1, current + 1);
  else if (event.key === "ArrowUp" && current >= 0) nextIndex = Math.max(0, current - 1);
  else if (event.key === "Home" || event.key === "PageUp") nextIndex = 0;
  else if (event.key === "End" || event.key === "PageDown") nextIndex = ordered.length - 1;
  if (nextIndex >= 0) {
    ordered[nextIndex]?.focus();
    event.preventDefault();
    event.stopPropagation();
  }
}

function onActionKeydown(event: KeyboardEvent) {
  if (event.defaultPrevented || event.isComposing || event.keyCode === 229 ||
      event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return false;
  const target = event.target as HTMLElement | null;
  if (target && ["ArrowLeft", "ArrowRight"].includes(event.key)) {
    const actions = target.closest(".ui-notification-actions");
    if (!actions) return false;
    const buttons = [...actions.querySelectorAll<HTMLElement>("button:not(:disabled)")];
    const index = buttons.indexOf(target);
    if (index === -1 || buttons.length < 2) return false;
    const next =
      event.key === "ArrowLeft"
        ? (index - 1 + buttons.length) % buttons.length
        : (index + 1) % buttons.length;
    buttons[next]?.focus();
    event.preventDefault();
    event.stopPropagation();
    return true;
  }
  return false;
}

function onDialogEscape(event: KeyboardEvent) {
  if (event.isComposing || event.keyCode === 229 || event.altKey ||
      event.ctrlKey || event.metaKey || event.shiftKey) event.preventDefault();
}

function onWindowKeydown(event: KeyboardEvent) {
  if (
    toasts.value.length > 0 &&
    dialogs.value.length === 0 &&
    event.key === "Escape" &&
    !event.isComposing &&
    event.keyCode !== 229 &&
    !(event.target instanceof Element &&
      event.target.closest('[role="menu"], [role="dialog"], [role="alertdialog"]')) &&
    !event.defaultPrevented &&
    !event.altKey &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.shiftKey
  ) {
    for (const prompt of notifications.prompts.value) {
      if (!prompt.modal) prompt.finish();
    }
    event.preventDefault();
  }
}

function onWindowFocus() {
  for (const id of [...waitingForWindowFocus]) {
    const prompt = toasts.value.find((item) => item.id === id);
    if (prompt) schedulePurge(prompt);
    else waitingForWindowFocus.delete(id);
  }
}

watch(
  toasts,
  (current, previous = []) => {
    const focusedIndex = previous.findIndex((item) => hasToastFocus(item.id));
    const focusedRemoved = focusedIndex >= 0 && !current.some((item) => item.id === previous[focusedIndex]?.id);
    const currentIds = new Set(current.map((item) => item.id));
    const prevIds = new Set(previous.map((item) => item.id));
    for (const item of previous) {
      if (!currentIds.has(item.id)) {
        clearToastState(item.id);
        expandedIds.value.delete(item.id);
      }
    }
    for (const item of current) {
      if (!prevIds.has(item.id)) schedulePurge(item);
    }
    void nextTick(() => {
      measureOverflow();
      if (focusedRemoved && current.length && dialogs.value.length === 0) {
        const next = current[Math.min(focusedIndex, current.length - 1)];
        if (next) toastEls.get(next.id)?.focus();
      } else if (
        focusedRemoved && !current.length && dialogs.value.length === 0 &&
        document.activeElement === document.body && toastReturnFocus?.isConnected
      ) {
        toastReturnFocus.focus();
      }
    });
  },
  { immediate: true },
);

watch(dialogs, () => {
  for (const prompt of toasts.value) schedulePurge(prompt);
});

onMounted(() => {
  window.addEventListener("keydown", onWindowKeydown);
  window.addEventListener("focus", onWindowFocus);
  window.addEventListener("resize", measureOverflow);
});

onBeforeUnmount(() => {
  for (const id of [...timers.keys()]) clearToastState(id);
  window.removeEventListener("keydown", onWindowKeydown);
  window.removeEventListener("focus", onWindowFocus);
  window.removeEventListener("resize", measureOverflow);
});

function dialogButtons(prompt: NotificationOptions) {
  const actions = prompt.actions.map((label, index) => ({
    label,
    index: index as number | undefined,
    cancel: index === prompt.cancelAction,
  }));
  const cancel = actions.find((action) => action.cancel) ?? {
    label: actions.length ? "Cancel" : "OK",
    index: undefined,
    cancel: true,
  };
  const buttons = actions.filter((action) => !action.cancel);
  const primary = buttons[0] ?? cancel;
  if (primaryOnRight) {
    buttons.splice(1, 0, cancel);
    buttons.reverse();
  } else {
    buttons.push(cancel);
  }
  return buttons.map((button) => ({ ...button, primary: button === primary }));
}
</script>

<template>
  <div v-if="toasts.length" class="ui-notification-stack" @keydown="onStackKeydown">
    <ContextMenu
      v-for="prompt in toasts"
      :key="prompt.id"
      label="Notification actions"
      :groups="notifications.menu.resolve({ id: prompt.id, message: prompt.message })"
      @update:open="onToastMenuOpen(prompt, $event)"
    >
      <section
        :ref="(el) => bindToastEl(prompt.id, el)"
        class="ui-notification-toast"
        :class="{ 'is-expanded': isExpanded(prompt) }"
        :data-severity="prompt.severity"
        role="group"
        :aria-label="prompt.message"
        :aria-description="`${prompt.severity[0]!.toUpperCase()}${prompt.severity.slice(1)} notification.${prompt.detail ? ` ${prompt.detail}` : ''}`"
        tabindex="-1"
        @mouseenter="mouseOver.add(prompt.id)"
        @mouseleave="onToastMouseLeave(prompt)"
        @focusout="onToastFocusOut(prompt, $event)"
        @focusin="onToastFocusIn"
        @mouseup="onMiddleMouseUp"
        @auxclick="onMiddleAuxClick(prompt, $event)"
      >
        <div class="ui-notification-heading">
          <span class="ui-notification-icon" :class="icons[prompt.severity]" aria-hidden="true" />
          <span
            :ref="(el) => bindMessageEl(prompt.id, el)"
            class="ui-notification-message"
            :role="prompt.severity === 'error' ? 'alert' : 'status'"
            >{{ prompt.message }}</span
          >
          <button
            v-if="canToggle(prompt)"
            type="button"
            class="ui-notification-action"
            :aria-label="isExpanded(prompt) ? 'Collapse notification' : 'Expand notification'"
            :aria-expanded="isExpanded(prompt)"
            @click="toggleExpand(prompt)"
          >
            <span
              :class="isExpanded(prompt) ? 'i-codicon-chevron-down' : 'i-codicon-chevron-up'"
              aria-hidden="true"
            />
          </button>
          <button
            type="button"
            class="ui-notification-close"
            aria-label="Dismiss notification"
            @click="prompt.finish()"
          >
            <span class="i-codicon-close" aria-hidden="true" />
          </button>
        </div>
        <p v-if="prompt.detail && isExpanded(prompt)" class="ui-notification-detail">
          {{ prompt.detail }}
        </p>
        <div v-if="hasActions(prompt)" class="ui-notification-actions">
          <Button
            v-for="(label, index) in prompt.actions"
            :key="index"
            :variant="index === 0 ? 'primary' : 'secondary'"
            @click="prompt.finish(index)"
          >
            {{ label }}
          </Button>
          <Button
            v-if="prompt.notificationId"
            variant="secondary"
            @click="notifications.suppress(prompt.notificationId)"
          >
            Don't Show Again
          </Button>
        </div>
      </section>
    </ContextMenu>
  </div>

  <AlertDialogRoot
    v-for="prompt in dialogs"
    :key="prompt.id"
    :open="true"
    @update:open="
      (open) => {
        if (!open) prompt.finish(prompt.cancelAction);
      }
    "
  >
    <AlertDialogPortal>
      <AlertDialogOverlay class="ui-notification-overlay" />
      <AlertDialogContent
        class="ui-notification-dialog"
        :data-severity="prompt.severity"
        @open-auto-focus.prevent
        @escape-key-down="onDialogEscape"
      >
        <div class="ui-notification-dialog-body">
          <div class="ui-notification-heading">
            <span class="ui-notification-icon" :class="icons[prompt.severity]" aria-hidden="true" />
            <AlertDialogTitle class="ui-notification-title">{{ prompt.message }}</AlertDialogTitle>
          </div>
          <AlertDialogDescription class="ui-notification-detail">{{
            prompt.detail
          }}</AlertDialogDescription>
        </div>
        <div class="ui-notification-actions" @keydown="onActionKeydown">
          <template v-for="button in dialogButtons(prompt)" :key="button.index ?? 'cancel'">
            <AlertDialogCancel v-if="button.cancel" as-child>
              <Button :variant="button.primary ? 'primary' : 'secondary'">{{
                button.label
              }}</Button>
            </AlertDialogCancel>
            <Button
              v-else
              :variant="button.primary ? 'primary' : 'secondary'"
              @click="prompt.finish(button.index)"
              >{{ button.label }}</Button
            >
          </template>
        </div>
      </AlertDialogContent>
    </AlertDialogPortal>
  </AlertDialogRoot>
</template>

<style scoped>
.ui-notification-stack {
  position: fixed;
  right: 3px;
  bottom: 25px;
  z-index: 2545;
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: 8px;
  padding: 4px;
  width: min(458px, calc(100vw - 6px));
  max-height: calc(100dvh - 48px);
  overflow: auto;
}

.ui-notification-toast,
.ui-notification-dialog {
  display: flex;
  flex-direction: column;
  max-width: 100%;
  background: var(--raised);
  color: var(--fg);
  user-select: text;
  -webkit-user-select: text;
}

.ui-notification-toast {
  width: 100%;
  padding: 10px 5px;
  border: 1px solid var(--border);
  border-radius: 4px;
  box-shadow: 0 0 12px var(--shadow);
  font-size: 13px;
  animation: ui-notification-enter 300ms ease-out;
}

@keyframes ui-notification-enter {
  from {
    opacity: 0;
    transform: translate3d(0, 100%, 0);
  }
  to {
    opacity: 1;
    transform: none;
  }
}

@media (prefers-reduced-motion: reduce) {
  .ui-notification-toast {
    animation-duration: 0ms;
  }
}

.ui-notification-heading,
.ui-notification-actions {
  display: flex;
  align-items: baseline;
  gap: 8px;
}

.ui-notification-actions {
  user-select: none;
  -webkit-user-select: none;
}

.ui-notification-actions :deep(button) {
  min-width: 0;
  max-width: 100%;
  white-space: normal;
  overflow-wrap: anywhere;
}

.ui-notification-toast .ui-notification-heading {
  align-items: flex-start;
  gap: 0;
}

.ui-notification-message,
.ui-notification-title,
.ui-notification-detail {
  flex: 1;
  min-width: 0;
  overflow-wrap: anywhere;
  white-space: pre-wrap;
  user-select: text;
  -webkit-user-select: text;
}

.ui-notification-toast .ui-notification-message {
  line-height: 22px;
  padding-left: 2px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ui-notification-toast.is-expanded .ui-notification-message {
  white-space: pre-wrap;
  text-overflow: clip;
}

.ui-notification-icon {
  flex: none;
  align-self: center;
  color: var(--accent);
}

.ui-notification-toast .ui-notification-icon {
  display: flex;
  align-items: center;
  justify-content: center;
  align-self: flex-start;
  flex: 0 0 16px;
  height: 22px;
  margin: 0 4px;
  font-size: 18px;
}

[data-severity="success"] .ui-notification-icon {
  color: var(--green);
}

[data-severity="warning"] .ui-notification-icon {
  color: var(--warning-fg);
}

[data-severity="error"] .ui-notification-icon {
  color: var(--red);
}

.ui-notification-actions {
  justify-content: flex-end;
  flex-wrap: wrap;
  margin-top: 8px;
}

.ui-notification-toast .ui-notification-actions {
  gap: 10px;
  padding: 0 5px;
}

.ui-notification-action,
.ui-notification-close {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 22px;
  height: 22px;
  margin-left: 4px;
  padding: 0;
  background: transparent;
  border: none;
  border-radius: 4px;
  color: inherit;
  cursor: pointer;
  font-size: 16px;
  line-height: 1;
  opacity: 0.75;
  user-select: none;
  -webkit-user-select: none;
}

.ui-notification-action:hover,
.ui-notification-close:hover {
  opacity: 1;
  background: var(--hover);
}

.ui-notification-overlay {
  position: fixed;
  inset: 0;
  z-index: 2599;
  background: #0006;
}

.ui-notification-dialog {
  position: fixed;
  left: 50%;
  top: 50%;
  z-index: 2600;
  width: min(440px, calc(100vw - 32px));
  max-height: calc(100dvh - 32px);
  overflow: auto;
  transform: translate(-50%, -50%);
  padding: 16px;
  border: 1px solid var(--control-border);
  border-radius: 6px;
  box-shadow: 0 4px 12px var(--shadow);
  font-size: 13px;
}

.ui-notification-dialog-body {
  min-height: 0;
  overflow: auto;
}

.ui-notification-dialog .ui-notification-heading {
  align-items: flex-start;
  gap: 12px;
}

.ui-notification-dialog .ui-notification-icon {
  align-self: flex-start;
  width: 24px;
  height: 24px;
  font-size: 24px;
}

.ui-notification-dialog .ui-notification-title {
  line-height: 24px;
}

.ui-notification-dialog .ui-notification-detail:not(:empty) {
  margin: 4px 0 0 36px;
  line-height: 20px;
}

.ui-notification-dialog .ui-notification-actions {
  flex: none;
  margin-top: 20px;
}

.ui-notification-title {
  font-size: 14px;
  font-weight: 600;
}

.ui-notification-detail:not(:empty) {
  margin: 8px 0 0;
}

.ui-notification-toast .ui-notification-detail:not(:empty) {
  margin: 4px 0 0 26px;
  font-size: 12px;
  line-height: 1.4;
  color: var(--muted);
}
</style>
