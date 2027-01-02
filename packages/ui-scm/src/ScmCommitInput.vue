<!--
  UI reference skill: vscode-ui
  Reference revision: 4378eb0b965339a354d357fcb5ae33d2e10bf20e
  Reference components: InputBox, Button, Dropdown
  Adaptation: Multiline commit input with VS Code-style primary action button and optional secondary command menu.
-->
<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import { useService } from "@harness/ui-di";
import { ActionMenu, MenuAction, type ResolvedMenuGroup } from "@harness/ui-menu";
import { UiScmService, type ScmProvider } from "./index.ts";
import { scmProviderLabel } from "./provider-label.ts";

const props = defineProps<{ provider: ScmProvider }>();
const scm = useService(UiScmService);
const textareaRef = ref<HTMLTextAreaElement>();
const MAX_INPUT_HEIGHT = 134;

function resizeInput() {
  const el = textareaRef.value;
  if (!el) return;
  el.style.height = "auto";
  const border = el.offsetHeight - el.clientHeight;
  const contentHeight = el.scrollHeight + border;
  el.style.height = `${Math.max(28, Math.min(contentHeight, MAX_INPUT_HEIGHT))}px`;
  el.style.overflowY = contentHeight > MAX_INPUT_HEIGHT ? "auto" : "hidden";
}

watch([textareaRef, () => props.provider.inputValue], () => {
  void nextTick(resizeInput);
}, { immediate: true });
const isMac = typeof navigator !== "undefined" && navigator.platform.includes("Mac");
const shortcut = isMac ? "Cmd+Enter" : "Ctrl+Enter";
const placeholder = computed(() =>
  (props.provider.inputPlaceholder || "Message ({0} to commit)").replaceAll("{0}", shortcut),
);

function parseCodiconLabel(raw: string): { icon?: string; spin?: boolean; text: string } {
  const match = raw.match(/\$\(([a-z0-9-]+)(~spin)?\)/i);
  const text = raw.replace(/\$\([a-z0-9-]+(?:~[a-z0-9-]+)?\)/gi, "").replace(/\s+/g, " ").trim();
  if (!match) return { text };
  return { icon: `i-codicon-${match[1]}`, spin: Boolean(match[2]), text };
}

const primaryAction = computed(() => {
  const { actionButton, acceptInputCommand, inputEnabled, inputVisible, inputValue } = props.provider;
  if (actionButton) {
    const parsed = parseCodiconLabel(actionButton.command.title || "Commit");
    return {
      icon: parsed.icon ?? "i-codicon-check",
      spin: parsed.spin ?? false,
      label: parsed.text || "Commit",
      tooltip: actionButton.command.tooltip || actionButton.description || parsed.text || "Commit",
      disabled: inputEnabled === false || actionButton.enabled === false,
      run: () => void scm.runCommand(actionButton.command.command),
    };
  }
  if (inputVisible !== false && acceptInputCommand) {
    const parsed = parseCodiconLabel(acceptInputCommand.title || "Commit");
    return {
      icon: parsed.icon ?? "i-codicon-check",
      spin: parsed.spin ?? false,
      label: parsed.text || "Commit",
      tooltip: acceptInputCommand.tooltip || parsed.text || "Commit",
      disabled: inputEnabled === false || !inputValue.trim(),
      run: () => scm.submitInput(props.provider),
    };
  }
  return undefined;
});

const secondaryMenuGroups = computed<readonly ResolvedMenuGroup[]>(() => {
  const groups = props.provider.actionButton?.secondaryCommands ?? [];
  return groups
    .filter((group) => group.length > 0)
    .map((group, groupIndex) => ({
      id: `secondary-${groupIndex}`,
      items: group.map((command, itemIndex) => {
        const parsed = parseCodiconLabel(command.title || command.command);
        return {
          item: MenuAction.create({
            id: `${command.command}-${groupIndex}-${itemIndex}`,
            label: parsed.text || command.command,
            icon: parsed.icon,
            run: () => scm.runCommand(command.command),
          }),
        };
      }),
    }));
});

let previousTemplate = "";
watch(
  [() => props.provider, () => props.provider.inputVisible, () => props.provider.commitTemplate],
  ([provider, visible, template], previous) => {
    if (provider !== previous?.[0]) previousTemplate = "";
    if (visible === false) return;

    const next = template ?? "";
    if (!provider.inputValue || provider.inputValue === previousTemplate) {
      provider.inputValue = next;
    }
    previousTemplate = next;
  },
  { immediate: true },
);

function acceptInput(event: KeyboardEvent) {
  const { inputEnabled, acceptInputCommand } = props.provider;
  const commitShortcut = isMac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
  if (!commitShortcut || event.defaultPrevented || event.altKey || event.shiftKey ||
    event.repeat || event.isComposing || event.keyCode === 229) return;
  if (inputEnabled === false || !acceptInputCommand) return;
  event.preventDefault();
  scm.submitInput(props.provider);
}
</script>

<template>
  <div v-if="provider.inputVisible !== false || primaryAction" class="scm-commit-box">
    <textarea
      v-if="provider.inputVisible !== false"
      ref="textareaRef"
      v-model="provider.inputValue"
      class="scm-input"
      rows="1"
      :aria-label="`Commit message for ${scmProviderLabel(provider)}`"
      :title="provider.rootPath"
      :placeholder="placeholder"
      :readonly="provider.inputEnabled === false"
      @input="resizeInput"
      @keydown.enter="acceptInput"
    />
    <div v-if="primaryAction" class="scm-action-button-group">
      <button
        type="button"
        class="scm-action-primary"
        :class="{ 'has-secondary': secondaryMenuGroups.length > 0 }"
        :disabled="primaryAction.disabled"
        :title="primaryAction.tooltip"
        @click="primaryAction.run"
      >
        <span
          v-if="primaryAction.icon"
          :class="[primaryAction.icon, { 'scm-spin': primaryAction.spin }]"
          aria-hidden="true"
        />
        <span class="scm-action-label">{{ primaryAction.label }}</span>
      </button>
      <span
        v-if="secondaryMenuGroups.length > 0"
        class="scm-action-separator"
        :class="{ disabled: primaryAction.disabled }"
        aria-hidden="true"
      >
        <span />
      </span>
      <ActionMenu
        v-if="secondaryMenuGroups.length > 0"
        :label="`More actions for ${primaryAction.label}`"
        :groups="secondaryMenuGroups"
        :disabled="primaryAction.disabled"
        align="end"
        class="scm-action-dropdown"
      >
        <span class="i-codicon-chevron-down" aria-hidden="true" />
      </ActionMenu>
    </div>
  </div>
</template>

<style scoped>
.scm-commit-box {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin: 4px 12px 6px;
}

.scm-input {
  display: block;
  width: 100%;
  box-sizing: border-box;
  padding: 4px 8px;
  font-size: 13px;
  line-height: 18px;
  font-family: inherit;
  margin: 0;
  border: 1px solid var(--vscode-input-border, var(--control-border));
  border-radius: 2px;
  background: var(--vscode-input-background, var(--input));
  color: var(--vscode-input-foreground, var(--fg));
  resize: none;
  overflow-y: hidden;
  min-height: 28px;
  max-height: 134px;
}

.scm-input::placeholder {
  color: var(--vscode-input-placeholderForeground, var(--subtle));
}

.scm-input:focus-visible {
  outline: 1px solid var(--vscode-focusBorder, var(--selection-border));
  outline-offset: -1px;
}

.scm-action-button-group {
  display: flex;
  align-items: stretch;
  width: 100%;
  min-width: 0;
  gap: 0;
  border-radius: 2px;
}

.scm-action-primary {
  flex: 1;
  min-width: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  height: 28px;
  padding: 0 10px;
  border: 0;
  border-radius: 2px;
  background: var(--vscode-button-background, var(--accent));
  color: var(--vscode-button-foreground, #fff);
  font-size: 13px;
  font-weight: 400;
  line-height: 18px;
  cursor: pointer;
}

.scm-action-primary.has-secondary {
  border-radius: 2px 0 0 2px;
}

.scm-action-primary:hover:not(:disabled) {
  background: var(--vscode-button-hoverBackground, color-mix(in srgb, var(--accent) 88%, #fff));
}

.scm-action-primary:focus-visible {
  outline: 1px solid var(--vscode-focusBorder, var(--selection-border));
  outline-offset: -1px;
}

.scm-action-primary:disabled {
  opacity: 0.45;
  cursor: default;
}

.scm-action-label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.scm-action-separator {
  flex: 0 0 1px;
  display: flex;
  padding: 4px 0;
  background: var(--vscode-button-background, var(--accent));
  box-sizing: border-box;
}

.scm-action-separator > span {
  width: 1px;
  height: 100%;
  background: var(--vscode-button-separator, color-mix(in srgb, var(--vscode-button-foreground, #fff) 35%, transparent));
}

.scm-action-separator.disabled {
  opacity: 0.45;
}

.scm-action-button-group :deep(.scm-action-dropdown) {
  flex: 0 0 24px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 28px;
  min-height: 28px;
  padding: 0;
  margin: 0;
  border: 0;
  border-radius: 0 2px 2px 0;
  background: var(--vscode-button-background, var(--accent));
  color: var(--vscode-button-foreground, #fff);
  font-size: 14px;
  cursor: pointer;
}

.scm-action-button-group :deep(.scm-action-dropdown:hover:not(:disabled)) {
  background: var(--vscode-button-hoverBackground, color-mix(in srgb, var(--accent) 88%, #fff));
}

.scm-action-button-group :deep(.scm-action-dropdown:focus-visible) {
  outline: 1px solid var(--vscode-focusBorder, var(--selection-border));
  outline-offset: -1px;
}

.scm-action-button-group :deep(.scm-action-dropdown:disabled) {
  opacity: 0.45;
  cursor: default;
}

.scm-spin {
  animation: scm-spin 1s linear infinite;
}

@keyframes scm-spin {
  from { transform: rotate(0deg); }
  to { transform: rotate(360deg); }
}
</style>
