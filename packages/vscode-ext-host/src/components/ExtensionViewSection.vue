<script setup lang="ts">
import { ref, watch } from "vue";
import { Notice } from "@harness/ui-components-base";
import { useService } from "@harness/ui-di";
import { WebviewPanelView } from "@harness/ui-webview";
import { ExtensionHostClientService } from "../client.ts";
import ExtensionTreeViewsPanel from "./ExtensionTreeViewsPanel.vue";
import ExtensionWelcomeView from "./ExtensionWelcomeView.vue";

const props = defineProps<{ viewId: string; type: string }>();
const extHost = useService(ExtensionHostClientService);
const pending = ref(false);
const resolutionError = ref<string>();

async function resolveView(viewId: string) {
  if (pending.value) return;
  pending.value = true;
  resolutionError.value = undefined;
  try {
    await extHost.resolveWebviewView(viewId);
  } catch (error) {
    resolutionError.value = error instanceof Error ? error.message : String(error);
  } finally {
    pending.value = false;
  }
}

watch(
  () => [props.viewId, props.type] as const,
  ([viewId, type]) => {
    extHost.activateView(viewId);
    if (type === "webview") void resolveView(viewId);
  },
  { immediate: true },
);
</script>

<template>
  <ExtensionTreeViewsPanel
    v-if="type === 'tree' && extHost.treeViews.has(viewId)"
    :view-ids="[viewId]"
    :hide-header="true"
  />
  <div v-else class="extension-view-section">
    <Notice v-if="resolutionError" severity="error">
      {{ resolutionError }}
      <button type="button" class="extension-view-retry" @click="resolveView(viewId)">
        Retry opening view
      </button>
    </Notice>
    <p v-else-if="pending" role="status" class="extension-view-loading">Opening view…</p>
    <div v-if="type === 'webview'" class="extension-webview-body">
      <WebviewPanelView
        v-if="extHost.webviewPanels.has(`wv-${viewId}`)"
        :webview-id="`wv-${viewId}`"
      />
      <ExtensionWelcomeView v-else :view-id="viewId" />
    </div>
    <ExtensionWelcomeView v-else :view-id="viewId" />
  </div>
</template>

<style scoped>
.extension-view-section {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
}

.extension-webview-body {
  flex: 1;
  min-height: 220px;
}

.extension-view-loading {
  margin: 8px;
  color: var(--muted);
  font-size: 12px;
}

.extension-view-retry {
  display: block;
  margin-top: 6px;
  border: 0;
  background: transparent;
  padding: 0;
  font: inherit;
  color: var(--vscode-textLink-foreground, var(--accent));
  cursor: pointer;
}
</style>
