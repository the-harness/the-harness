<script setup lang="ts">
import { computed, ref, shallowRef, watch } from "vue";
import { RpcClientService } from "@harness/rpc";
import { StateSyncClientService } from "@harness/state-sync";
import { Button } from "@harness/ui-components-base";
import { useOptionalService, useService } from "@harness/ui-di";
import { UiNotificationService } from "@harness/ui-notifications";
import {
  RemoteHostProvidersContract,
  RemoteHostProvidersStateSyncContract,
  type ConfiguredProviderInfo,
  type RemoteExecutionTarget,
  type RemoteHostProviderSummary,
} from "../contract.ts";
import { UiProviderManagerService } from "./index.ts";
import ProviderEditor from "./ProviderEditor.vue";

type Page =
  | { readonly kind: "list" }
  | { readonly kind: "create"; readonly type: string }
  | { readonly kind: "edit"; readonly provider: ConfiguredProviderInfo };

const service = useService(UiProviderManagerService);
const rpcClient = useOptionalService(RpcClientService);
const stateSync = useOptionalService(StateSyncClientService);
const notifications = useOptionalService(UiNotificationService);
const remoteHostRpc = rpcClient?.use(RemoteHostProvidersContract);
const remoteHostRevision = stateSync?.use(RemoteHostProvidersStateSyncContract).revision;

const page = shallowRef<Page>({ kind: "list" });
const remoteHostList = shallowRef<readonly RemoteHostProviderSummary[]>([]);
const updatingExecution = ref<string | null>(null);

const typeNames = computed(() => new Map(service.types.value.map((item) => [item.type, item.name])));
const availableTypes = computed(() => service.types.value);

async function refreshRemoteHosts() {
  if (!remoteHostRpc) return;
  try {
    remoteHostList.value = await remoteHostRpc.list();
  } catch {
    remoteHostList.value = [];
  }
}

watch(() => remoteHostRevision?.value, () => void refreshRemoteHosts(), { immediate: true });

async function setExecution(provider: RemoteHostProviderSummary, execution: RemoteExecutionTarget) {
  if (!remoteHostRpc || provider.execution === execution || updatingExecution.value === provider.id) return;
  updatingExecution.value = provider.id;
  try {
    await remoteHostRpc.setExecution({ id: provider.id, execution });
    await refreshRemoteHosts();
  } catch (err) {
    notifications?.error(err instanceof Error ? err.message : String(err));
  } finally {
    updatingExecution.value = null;
  }
}

function openCreate() {
  const first = availableTypes.value[0];
  if (first) page.value = { kind: "create", type: first.type };
}

function closeEditor() {
  page.value = { kind: "list" };
}
</script>

<template>
  <section class="model-providers-panel">
    <template v-if="page.kind === 'list'">
      <header class="model-providers-header">
        <div>
          <h3>Model Providers</h3>
          <p class="model-providers-subtitle">Configure and manage model providers on this Harness instance.</p>
        </div>
        <div class="model-providers-add">
          <Button
            variant="primary"
            :disabled="availableTypes.length === 0"
            @click="openCreate"
          >
            <span class="i-codicon-add" aria-hidden="true" />
            Add Provider
          </Button>
        </div>
      </header>
      <p v-if="!service.providers.value.length" class="model-providers-empty">
        No configured providers yet.
      </p>
      <ul v-else class="model-providers-list">
        <li v-for="provider in service.providers.value" :key="provider.id" class="model-provider-row">
          <div class="model-provider-copy">
            <strong>{{ provider.name }}</strong>
            <span class="model-provider-meta">{{ typeNames.get(provider.type) ?? provider.type }} · {{ provider.id }}</span>
          </div>
          <Button
            @click="page = { kind: 'edit', provider }"
          >
            Edit
          </Button>
        </li>
      </ul>
      <section v-if="remoteHostList.length" class="model-providers-host-section">
        <h4>From Host</h4>
        <ul class="model-providers-list">
          <li v-for="provider in remoteHostList" :key="provider.id" class="model-provider-row">
            <div class="model-provider-copy">
              <strong>{{ provider.name }}</strong>
              <span class="model-provider-meta">
                {{ provider.modelCount }} models · {{ provider.execution === "host" ? "Proxy" : "Remote" }}
              </span>
            </div>
            <div v-if="provider.configurable" class="model-providers-add">
              <Button
                :variant="provider.execution === 'remote' ? 'primary' : 'secondary'"
                :disabled="updatingExecution === provider.id"
                @click="setExecution(provider, 'remote')"
              >
                Remote
              </Button>
              <Button
                :variant="provider.execution === 'host' ? 'primary' : 'secondary'"
                :disabled="updatingExecution === provider.id"
                @click="setExecution(provider, 'host')"
              >
                Proxy
              </Button>
            </div>
          </li>
        </ul>
      </section>
    </template>
    <template v-else>
      <ProviderEditor
        :key="page.kind === 'create' ? 'create' : page.provider.id"
        :type="page.kind === 'create' ? page.type : page.provider.type"
        :provider="page.kind === 'edit' ? page.provider : undefined"
        @saved="closeEditor"
        @removed="closeEditor"
        @cancel="closeEditor"
      />
    </template>
  </section>
</template>

<style scoped>
.model-providers-panel {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.model-providers-header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.model-providers-header h3,
.model-providers-host-section h4 {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
  color: var(--strong);
}
.model-providers-host-section {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding-top: 8px;
  border-top: 1px solid var(--border);
}
.model-providers-subtitle,
.model-providers-empty {
  margin: 4px 0 0;
  color: var(--muted);
  font-size: 12px;
}
.model-providers-add {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.model-provider-type-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 12px;
  color: var(--strong);
}
.model-providers-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin: 0;
  padding: 0;
  list-style: none;
}
.model-provider-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 8px 10px;
  border: 1px solid var(--border);
  border-radius: 4px;
}
.model-provider-copy {
  display: flex;
  flex-direction: column;
  min-width: 0;
}
.model-provider-copy strong {
  color: var(--strong);
  font-size: 13px;
}
.model-provider-meta {
  color: var(--muted);
  font-size: 12px;
}
</style>
