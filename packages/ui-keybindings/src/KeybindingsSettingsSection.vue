<script setup lang="ts">
import KeybindingsEditor from "./KeybindingsEditor.vue";
import type { KeybindingsEditorShortcuts } from "./editorShortcuts.ts";
defineProps<{ shortcuts: KeybindingsEditorShortcuts }>();
</script>

<template>
  <KeybindingsEditor :shortcuts="shortcuts" />
</template>
