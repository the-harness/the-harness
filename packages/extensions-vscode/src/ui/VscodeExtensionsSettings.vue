<script setup lang="ts">
import { UiExtensionClient } from "@harness/extensions/ui";
import { computed, ref, watch } from "vue";
import { Button } from "@harness/ui-components-base";
import { useService } from "@harness/ui-di";
import { UiNotificationService } from "@harness/ui-notifications";
import { VscodeExtensionsRpc, VscodeExtensionsStateSync } from "../types.ts";

const notifications = useService(UiNotificationService);
const extensionClient = useService(UiExtensionClient);
const rpc = extensionClient.rpc.use(VscodeExtensionsRpc);
const { config } = extensionClient.stateSync.use(VscodeExtensionsStateSync);

const directoriesText = ref("");
const saving = ref(false);
const loading = computed(() => !config.value);

watch(
  () => config.value?.directories,
  (dirs) => {
    if (dirs) directoriesText.value = dirs.join("\n");
  },
  { immediate: true },
);

async function saveDirectories(): Promise<void> {
  if (loading.value || saving.value) return;
  saving.value = true;
  try {
    const directories = directoriesText.value
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
    await rpc.setDirectories({ directories });
    notifications.success("Saved VS Code extension scan directories");
  } catch (error) {
    notifications.error(error instanceof Error ? error.message : String(error));
  } finally {
    saving.value = false;
  }
}

async function resetDirectories(): Promise<void> {
  if (loading.value || saving.value) return;
  saving.value = true;
  try {
    await rpc.resetDirectories();
    notifications.success("Reset VS Code extension scan directories to defaults");
  } catch (error) {
    notifications.error(error instanceof Error ? error.message : String(error));
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <div class="setting">
    <strong>Local VS Code Extensions: Scan Directories</strong>
    <span>One directory per line. Later directories take precedence when versions match.</span>
    <span v-if="loading" role="status">Loading VS Code extension settings…</span>
    <textarea
      v-model="directoriesText"
      rows="4"
      class="vscode-dirs-input"
      aria-label="VS Code Extension Scan Directories"
      :disabled="loading || saving"
    />
    <div class="vscode-setting-row">
      <Button :disabled="loading || saving" @click="saveDirectories">
        {{ saving ? "Saving…" : "Save" }}
      </Button>
      <Button :disabled="loading || saving" @click="resetDirectories">
        Reset
      </Button>
    </div>
  </div>
</template>

<style scoped>
.vscode-dirs-input {
  width: 100%;
  box-sizing: border-box;
  padding: 6px 8px;
  border: 1px solid var(--border);
  border-radius: 4px;
  background: var(--bg);
  color: var(--fg);
  font-family: var(--font-mono, monospace);
  font-size: 12px;
  line-height: 1.5;
  resize: vertical;
}
.vscode-setting-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}
</style>
