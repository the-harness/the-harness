<!--
  UI reference skill: vscode-ui
  Reference revision: 4378eb0b965339a354d357fcb5ae33d2e10bf20e
  Reference components: InputBox
  Adaptation: Multiline commit input using the Changes panel's existing theme and padding.
-->
<script setup lang="ts">
import { computed, watch } from "vue";
import { UiCommandsService } from "@harness/ui-commands";
import { useService } from "@harness/ui-di";
import type { ScmProvider } from "./index.ts";

const props = defineProps<{ provider: ScmProvider }>();
const commands = useService(UiCommandsService);
const isMac = typeof navigator !== "undefined" && navigator.platform.includes("Mac");
const shortcut = isMac ? "Cmd+Enter" : "Ctrl+Enter";
const placeholder = computed(() =>
  (props.provider.inputPlaceholder || "Message ({0} to commit)").replaceAll("{0}", shortcut),
);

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
  if (!commitShortcut || event.altKey || event.shiftKey || event.repeat || event.isComposing) return;
  if (inputEnabled === false || !acceptInputCommand) return;
  event.preventDefault();
  void commands.execute(acceptInputCommand.command);
}
</script>

<template>
  <textarea
    v-if="provider.inputVisible !== false"
    v-model="provider.inputValue"
    class="scm-input"
    rows="3"
    :aria-label="`Commit message for ${provider.label}`"
    :placeholder="placeholder"
    :readonly="provider.inputEnabled === false"
    @keydown.enter="acceptInput"
  />
</template>

<style scoped>
.scm-input {
  display: block;
  width: 100%;
  box-sizing: border-box;
  padding: 5px 8px;
  font-size: 12px;
  margin-bottom: 8px;
  resize: vertical;
}
</style>
