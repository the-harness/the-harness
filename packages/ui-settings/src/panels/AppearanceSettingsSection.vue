<script setup lang="ts">
import { SelectBox, Switch } from "@harness/ui-components-base";
import { useOptionalService, useService } from "@harness/ui-di";
import { MarkdownHighlighterService } from "@harness/ui-markdown";
import { UiWorkbenchService } from "@harness/ui-workbench";
import { AppearanceSettingsSlot } from "../service.ts";

const workbench = useService(UiWorkbenchService);
const markdown = useOptionalService(MarkdownHighlighterService);
const themePreference = workbench.themePreference;
</script>

<template>
  <AppearanceSettingsSlot>
    <label class="setting">
      <strong>Color theme</strong>
      <span>Applies across the workbench.</span>
      <SelectBox
        v-model="themePreference"
        aria-label="Color theme"
        :options="[
          { label: 'System', value: 'system' },
          { label: 'Dark 2026', value: 'dark' },
          { label: 'Light 2026', value: 'light' },
        ]"
      />
    </label>
  </AppearanceSettingsSlot>
  <template v-if="markdown">
    <label class="setting">
      <strong>Code block word wrap</strong>
      <span>Wrap long lines in chat markdown code blocks instead of scrolling horizontally.</span>
      <Switch v-model="markdown.codeBlockWordWrap.value" aria-label="Code block word wrap" />
    </label>
    <label class="setting">
      <strong>Code block line numbers</strong>
      <span>Show line numbers in chat markdown code blocks.</span>
      <Switch v-model="markdown.codeBlockLineNumbers.value" aria-label="Code block line numbers" />
    </label>
  </template>
</template>
