<!--
UI reference skill: vscode-ui
Reference revision: 4378eb0b965339a354d357fcb5ae33d2e10bf20e
Reference components: SelectBox
Adaptation: Existing native SelectBox controls for contributed appearance choices and persisted selection.
-->
<script setup lang="ts">
import { computed } from "vue";
import { SelectBox } from "@harness/ui-components-base";
import { VscodeConfigService } from "@harness/vscode-config";
import { useService } from "@harness/ui-di";
import { ExtensionHostClientService } from "../client.ts";

const config = useService(VscodeConfigService);
const extHost = useService(ExtensionHostClientService);
const themes = computed(() => extHost.activeContributions?.availableThemes ?? []);
const icons = computed(() => extHost.activeContributions?.availableIconThemes ?? []);
const themeOptions = computed(() => [
  { label: "Default", value: "" },
  ...themes.value.map((theme) => ({ label: theme.label, value: theme.id })),
]);
const iconOptions = computed(() => [
  { label: "Default", value: "" },
  ...icons.value.map((theme) => ({ label: theme.label, value: theme.id })),
]);
const theme = computed({
  get: () => config.get<string>("workbench.colorTheme", "") ?? "",
  set: (id: string) => {
    void config.set("workbench.colorTheme", id || undefined);
  },
});
const iconTheme = computed({
  get: () => {
    const current = config.get<string>("workbench.iconTheme", "") ?? "";
    return icons.value.some((item) => item.id === current) ? current : "";
  },
  set: (id: string) => {
    void config.set("workbench.iconTheme", id);
  },
});
</script>

<template>
  <label v-if="themes.length" class="setting">
    <strong>Color theme</strong>
    <span>Choose your workbench appearance.</span>
    <SelectBox v-model="theme" :options="themeOptions" aria-label="Color theme" />
  </label>
  <slot v-else />
  <label v-if="icons.length" class="setting">
    <strong>File icon theme</strong>
    <span>Choose icons for files and folders.</span>
    <SelectBox v-model="iconTheme" :options="iconOptions" aria-label="File icon theme" />
  </label>
</template>
