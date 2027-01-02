<script setup lang="ts">
import { BrowserBackendField, BrowserProxyModeField } from "@harness/browser/config";
import { UiConfigService } from "@harness/config/ui";
import { RpcClientService } from "@harness/rpc";
import { useService } from "@harness/ui-di";
import { onMounted, ref } from "vue";
import { BrowserProxyRpcContract } from "../contract.ts";

const proxyRpc = useService(RpcClientService).use(BrowserProxyRpcContract);
const browserBackend = useService(UiConfigService).use(BrowserBackendField);
const proxyMode = useService(UiConfigService).use(BrowserProxyModeField);

const port = ref<number | null>(null);
const loading = ref(true);
const errorMsg = ref("");

async function refresh() {
  loading.value = true;
  errorMsg.value = "";
  try {
    port.value = await proxyRpc.port();
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : String(err);
  } finally {
    loading.value = false;
  }
}

onMounted(() => {
  void refresh();
});
</script>

<template>
  <div class="harness-browser-settings">
    <div class="harness-browser-settings-header">
      <h3 class="harness-browser-settings-title">In-App Browser</h3>
      <button type="button" class="harness-browser-settings-btn" @click="void refresh()">
        Refresh
      </button>
    </div>

    <div class="harness-browser-settings-row">
      <div class="harness-browser-settings-label">Browser Runtime</div>
      <div class="harness-browser-settings-value">
        <select v-model="browserBackend" class="harness-browser-settings-select">
          <option value="proxy">Reverse Proxy (&lt;iframe&gt;)</option>
          <option value="cdp">Backend Chromium (CDP + Screencast)</option>
        </select>
      </div>
    </div>

    <div v-if="browserBackend === 'proxy'" class="harness-browser-settings-row">
      <div class="harness-browser-settings-label">Proxy Window Mode</div>
      <div class="harness-browser-settings-value">
        <select v-model="proxyMode" class="harness-browser-settings-select">
          <option value="in-app">In-App Tab</option>
          <option value="standalone">Standalone Browser Tab</option>
        </select>
      </div>
    </div>

    <div v-if="errorMsg" class="harness-browser-settings-error">{{ errorMsg }}</div>

    <div class="harness-browser-settings-row">
      <div class="harness-browser-settings-label">Proxy Status</div>
      <div class="harness-browser-settings-value">
        <span v-if="loading">Checking...</span>
        <span v-else-if="port && port > 0" class="status-ok">
          Running on loopback port {{ port }} (<code>*.proxy.localhost:{{ port }}</code>)
        </span>
        <span v-else class="status-off">Not running</span>
      </div>
    </div>

    <div class="harness-browser-settings-row">
      <div class="harness-browser-settings-label">Dialog Policy</div>
      <div class="harness-browser-settings-value">
        <code>window.alert</code>, <code>confirm</code>, and <code>prompt</code> are intercepted
        non-blockingly so pages cannot freeze the workspace.
      </div>
    </div>
  </div>
</template>

<style scoped>
.harness-browser-settings {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 8px 0;
  font-size: 12px;
  color: var(--h-fg);
}

.harness-browser-settings-header,
.harness-browser-settings-subhead {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.harness-browser-settings-title {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
  color: var(--h-strong);
}

.harness-browser-settings-row {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 8px 10px;
  border: 1px solid var(--h-border);
  border-radius: 4px;
  background: var(--h-surface);
}

.harness-browser-settings-label {
  font-weight: 600;
  font-size: 12px;
  color: var(--h-strong);
}

.harness-browser-settings-select {
  width: 100%;
  max-width: 320px;
  padding: 4px 8px;
  border-radius: 4px;
  border: 1px solid var(--h-border);
  background: var(--h-bg, transparent);
  color: var(--h-fg);
  font-size: 12px;
}

.harness-browser-settings-value {
  color: var(--h-muted);
}

.status-ok {
  color: var(--h-green);
}

.status-off {
  color: var(--h-red);
}

.harness-browser-settings-btn {
  padding: 3px 8px;
  border: 1px solid var(--h-control-border);
  border-radius: 3px;
  background: var(--h-raised);
  color: var(--h-fg);
  font-size: 11px;
  cursor: pointer;
}

.harness-browser-settings-btn:hover:not(:disabled) {
  background: var(--h-hover);
  color: var(--h-strong);
}

.harness-browser-settings-error {
  padding: 6px 8px;
  border-radius: 3px;
  border: 1px solid var(--h-error-border);
  background: var(--h-error-bg);
  color: var(--h-red);
}

.harness-browser-settings-section {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.harness-browser-settings-empty {
  color: var(--h-muted);
  font-size: 11px;
}

.harness-browser-settings-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.harness-browser-settings-item {
  padding: 6px 8px;
  border: 1px solid var(--h-border);
  border-radius: 3px;
  background: var(--h-surface);
}

.item-name {
  font-weight: 500;
  color: var(--h-strong);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.item-meta {
  font-size: 11px;
  color: var(--h-muted);
}
</style>
