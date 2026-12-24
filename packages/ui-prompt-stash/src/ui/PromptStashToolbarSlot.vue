<!--
  UI reference skill: vscode-ui
  Reference revision: 4378eb0b965339a354d357fcb5ae33d2e10bf20e
  Reference components: IconButton, CountBadge
  Adaptation: Minimal composer toolbar stash action and count badge linked to the global Prompt Stash secondary sidebar view.
-->
<!-- Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT License. -->
<script setup lang="ts">
import { computed, inject, onBeforeUnmount, ref } from "vue";
import { ChatComposerContextKey, UiComposerService } from "@harness/chat-composer/ui";
import type { SessionId } from "@harness/session-manager/types";
import { IconButton } from "@harness/ui-components-base";
import { useOptionalService, useService } from "@harness/ui-di";
import { formatKeybinding } from "@harness/ui-keybindings";
import { UiSecondarySidebarService } from "@harness/ui-secondary-sidebar";
import { mergeStashIntoDraft, UiPromptStashService } from "../index.ts";
import { PROMPT_STASH_PANEL_ID, PromptStashUiBridge } from "./bridge.ts";

defineProps<{ sessionId?: SessionId }>();

const composer = useService(UiComposerService);
const stash = useService(UiPromptStashService);
const secondarySidebar = useOptionalService(UiSecondarySidebarService);
const bridge = useOptionalService(PromptStashUiBridge);
const composerContext = inject(ChatComposerContextKey, undefined);

const justStashed = ref(false);
let pulseTimer: ReturnType<typeof setTimeout> | undefined;
onBeforeUnmount(() => {
  if (pulseTimer !== undefined) clearTimeout(pulseTimer);
});

const isEditingQueue = computed(() => composerContext?.isEditingQueue.value ?? false);
const hasDraftContent = computed(() => {
  if (composerContext) return composerContext.hasDraftContent.value;
  return composer.draft.value.length > 0;
});

const shortcutLabel = computed(
  () => bridge?.keybinding.value?.formatted.value || formatKeybinding("mod+s"),
);

const isStashPanelOpen = computed(
  () =>
    secondarySidebar?.visible.value === true &&
    secondarySidebar?.active.value === PROMPT_STASH_PANEL_ID,
);

const stashButtonLabel = computed(() => `Stash prompt (${shortcutLabel.value})`);
const badgeButtonLabel = computed(() => {
  const count = stash.count.value;
  const suffix = count === 1 ? "1 stashed prompt" : `${count} stashed prompts`;
  return `Prompt Stash: ${suffix}`;
});

function triggerPulse() {
  justStashed.value = true;
  if (pulseTimer !== undefined) clearTimeout(pulseTimer);
  pulseTimer = setTimeout(() => {
    justStashed.value = false;
    pulseTimer = undefined;
  }, 450);
}

function stashDraft(): boolean {
  if (isEditingQueue.value || !hasDraftContent.value) return false;
  if (composerContext?.attachmentStatus.value) {
    composer.notice.value = "Wait for image uploads to finish before stashing.";
    return true;
  }
  const created = stash.push(composer.draft.value);
  if (!created) return false;
  composer.draft.value = [];
  composer.notice.value = "";
  triggerPulse();
  composerContext?.focusInput();
  return true;
}

function toggleStashPanel() {
  if (!secondarySidebar) return;
  if (isStashPanelOpen.value) {
    secondarySidebar.hide();
  } else {
    secondarySidebar.open(PROMPT_STASH_PANEL_ID);
  }
}

function handleStashShortcut(event: KeyboardEvent): boolean {
  if (event.repeat) return true;
  if (composerContext?.isComposing.value || isEditingQueue.value) return false;
  if (hasDraftContent.value) {
    return stashDraft();
  }
  if (stash.count.value === 1) {
    const popped = stash.pop();
    if (popped) {
      composer.draft.value = mergeStashIntoDraft(composer.draft.value, popped.blocks);
      composerContext?.focusInput({ atEnd: true });
    }
    return true;
  }
  if (stash.count.value > 1) {
    secondarySidebar?.open(PROMPT_STASH_PANEL_ID);
    return true;
  }
  // Prevent the browser's native Save Page dialog even when both composer and stash are empty.
  return true;
}

bridge?.keybinding.value?.use({
  target: () => composerContext?.inputEl.value,
  when: () => !isEditingQueue.value,
  allowInInput: true,
  run: handleStashShortcut,
});
</script>

<template>
  <IconButton
    v-if="hasDraftContent && !isEditingQueue"
    icon="i-codicon-fold-down"
    :label="stashButtonLabel"
    @click="stashDraft"
  />
  <button
    v-if="stash.count.value > 0"
    type="button"
    class="stash-toolbar-badge"
    :class="{ active: isStashPanelOpen, pulsed: justStashed }"
    :title="badgeButtonLabel"
    :aria-label="badgeButtonLabel"
    :aria-pressed="isStashPanelOpen"
    @click="toggleStashPanel"
  >
    <span class="i-codicon-archive stash-toolbar-icon" aria-hidden="true" />
    <span class="stash-toolbar-count">{{ stash.count.value }}</span>
  </button>
  <slot />
</template>

<style scoped>
.stash-toolbar-badge {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  height: 24px;
  padding: 0 6px;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--muted);
  font-size: 11px;
  line-height: 1;
  cursor: pointer;
  transition: background-color 120ms ease, color 120ms ease;
}

.stash-toolbar-badge:hover {
  background: var(--hover);
  color: var(--fg);
}

.stash-toolbar-badge.active {
  background: var(--selected);
  color: var(--selected-fg);
}

.stash-toolbar-badge.pulsed {
  background: color-mix(in srgb, var(--vscode-badge-background, var(--accent)) 22%, transparent);
  color: var(--fg);
}

.stash-toolbar-badge:focus-visible {
  outline: 1px solid var(--selection-border);
  outline-offset: -1px;
}

.stash-toolbar-icon {
  font-size: 14px;
}

.stash-toolbar-count {
  font-variant-numeric: tabular-nums;
  font-weight: 500;
}
</style>
