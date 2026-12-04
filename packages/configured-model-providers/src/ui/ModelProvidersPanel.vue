<!-- UI reference skill: vscode-ui; revision: 4378eb0b965339a354d357fcb5ae33d2e10bf20e; components: SettingsEditor, List, Toolbar. Adaptation: Global settings model provider list with immediate create flow on empty state. -->
<script setup lang="ts">
import { computed, nextTick, ref, shallowRef, useTemplateRef, watch } from "vue";
import {
  ModelProvidersContract,
  ModelProvidersStateSyncContract,
  RemoteHostProvidersContract,
  type ProviderSummary,
  type RemoteExecutionTarget,
  type RemoteHostProviderSummary,
} from "../contract.ts";
import { RpcClientService } from "@harness/rpc";
import { StateSyncClientService } from "@harness/state-sync";
import { ChatModelsStateSyncContract, ChatRpcContract } from "@harness/chat-session/contract";
import type { ChatModel } from "@harness/chat-session/types";
import { Button, IconButton, Notice } from "@harness/ui-components-base";
import { useService } from "@harness/ui-di";
import { UiNotificationService } from "@harness/ui-notifications";
import { UiSettingsService } from "@harness/ui-settings";
import ProviderEditor from "./ProviderEditor.vue";
import { useRemoteHostRevision } from "./remoteHost.ts";

type Page =
  | { readonly kind: "list" }
  | { readonly kind: "create" }
  | { readonly kind: "edit"; readonly provider: ProviderSummary };

const providersRpc = useService(RpcClientService).use(ModelProvidersContract);
const stateSync = useService(StateSyncClientService);
const revision = stateSync.use(ModelProvidersStateSyncContract).revision;
const remoteHostRpc = useService(RpcClientService).use(RemoteHostProvidersContract);
const { revision: remoteHostRevision, ensure: ensureRemoteHostSync } = useRemoteHostRevision(stateSync);
const modelsRpc = useService(RpcClientService).use(ChatRpcContract);
const modelRevision = stateSync.use(ChatModelsStateSyncContract).revision;
const models = shallowRef<readonly ChatModel[]>([]);
const notifications = useService(UiNotificationService);
const settings = useService(UiSettingsService);
const root = useTemplateRef("root");
const providerList = shallowRef<readonly ProviderSummary[]>([]);
const remoteHostList = shallowRef<readonly RemoteHostProviderSummary[]>([]);
const updatingExecution = ref<string | null>(null);
const page = shallowRef<Page>({ kind: "list" });
const heading = useTemplateRef("heading");
const loaded = ref(false);
const loading = ref(false);
const initialSettled = ref(false);
const error = ref("");
let listRequest = 0;

const availableCounts = computed(() => {
  const counts = new Map<string, number>();
  for (const model of models.value) {
    counts.set(model.provider, (counts.get(model.provider) ?? 0) + 1);
  }
  return counts;
});

const builtIn = computed(() => {
  const configured = new Set(providerList.value.map((provider) => provider.id));
  const remoteHostIds = new Set(remoteHostList.value.map((provider) => provider.id));
  return Array.from(availableCounts.value, ([id, count]) => ({ id, count })).filter(
    ({ id }) => !configured.has(id) && !remoteHostIds.has(id),
  );
});

function hostModelCount(provider: RemoteHostProviderSummary): number {
  return availableCounts.value.get(provider.id) ?? provider.modelCount;
}

async function setRemoteExecution(
  provider: RemoteHostProviderSummary,
  execution: RemoteExecutionTarget,
) {
  if (provider.execution === execution || updatingExecution.value) return;
  updatingExecution.value = provider.id;
  try {
    await remoteHostRpc.setExecution({ id: provider.id, execution });
    await load();
  } catch (cause) {
    notifications.error(cause instanceof Error ? cause.message : String(cause));
  } finally {
    updatingExecution.value = null;
  }
}

function modelCount(provider: ProviderSummary): number {
  return availableCounts.value.get(provider.id) ?? provider.models.length;
}

function isFocusedCategory() {
  return Boolean(root.value?.closest(".settings-providers-only"));
}

async function load() {
  const request = ++listRequest;
  loading.value = true;
  error.value = "";
  try {
    const [providers, hostProviders, available] = await Promise.all([
      providersRpc.list(),
      remoteHostRpc.list().then(
        (items) => {
          ensureRemoteHostSync();
          return items;
        },
        () => [],
      ),
      modelsRpc.listModels().catch(() => models.value),
    ]);
    if (request !== listRequest) return;
    providerList.value = providers;
    remoteHostList.value = hostProviders;
    models.value = available;
    loaded.value = true;
    if (!initialSettled.value) {
      initialSettled.value = true;
      if (
        providers.length === 0 &&
        hostProviders.length === 0 &&
        builtIn.value.length === 0 &&
        isFocusedCategory()
      ) {
        page.value = { kind: "create" };
      }
    }
  } catch (cause) {
    if (request === listRequest) error.value = cause instanceof Error ? cause.message : String(cause);
  } finally {
    if (request === listRequest) loading.value = false;
  }
}

function navigate(next: Page) {
  if (next.kind !== "list" && root.value && !isFocusedCategory()) {
    settings.open("providers");
  }
  page.value = next;
  void nextTick(() => heading.value?.focus());
  if (next.kind === "list") void load();
}

function saved(provider: ProviderSummary) {
  navigate({ kind: "list" });
  notifications.success(`${provider.name} saved`);
}

function removed(provider: ProviderSummary) {
  navigate({ kind: "list" });
  notifications.success(`${provider.name} deleted`);
}

watch([() => revision.value, () => remoteHostRevision.value, () => modelRevision.value], load, {
  immediate: true,
});
</script>

<template>
  <section ref="root" class="model-providers" aria-label="Model providers">
    <header class="providers-page-heading">
      <IconButton
        v-if="page.kind !== 'list'"
        icon="i-codicon-arrow-left"
        label="Back to providers"
        @click="navigate({ kind: 'list' })"
      />
      <div class="providers-heading-copy">
        <h3 ref="heading" tabindex="-1">
          {{
            page.kind === "create"
              ? "Add Provider"
              : page.kind === "edit"
                ? page.provider.name
                : "Model Providers"
          }}
        </h3>
      </div>
      <Button
        v-if="page.kind === 'list'"
        variant="primary"
        :disabled="!loaded"
        @click="navigate({ kind: 'create' })"
      >
        <span class="i-codicon-add" aria-hidden="true" />
        Add Provider
      </Button>
    </header>

    <template v-if="page.kind === 'list'">
      <Notice v-if="error" severity="error" variant="banner" class="providers-error">
        {{ error }}
        <template #actions>
          <Button :disabled="loading" @click="load">Retry</Button>
        </template>
      </Notice>
      <p v-if="loading && !loaded" role="status" class="providers-muted">Loading…</p>
      <template v-if="loaded">
        <ul v-if="providerList.length" class="providers-list">
          <li v-for="provider in providerList" :key="provider.id">
            <button
              class="providers-row"
              type="button"
              @click="navigate({ kind: 'edit', provider })"
            >
              <span class="providers-glyph i-codicon-server" aria-hidden="true" />
              <span class="providers-row-main">
                <strong>{{ provider.name }}</strong>
                <span class="providers-muted">{{ provider.baseUrl }}</span>
              </span>
              <span class="providers-muted"
                >{{ modelCount(provider) }}
                {{ modelCount(provider) === 1 ? "model" : "models" }}</span
              >
              <span class="i-codicon-chevron-right providers-muted" aria-hidden="true" />
            </button>
          </li>
        </ul>
        <p v-else-if="!builtIn.length && !remoteHostList.length" class="providers-empty">No providers configured.</p>

        <section v-if="remoteHostList.length" class="providers-group" aria-label="From host">
          <h4>From Host</h4>
          <ul class="providers-list">
            <li v-for="provider in remoteHostList" :key="provider.id" class="providers-row providers-host-row">
              <span class="providers-glyph i-codicon-vm-connect" aria-hidden="true" />
              <span class="providers-row-main">
                <strong>{{ provider.name }}</strong>
                <span class="providers-muted">
                  From host (read-only){{ provider.baseUrl ? ` · ${provider.baseUrl}` : "" }}
                </span>
              </span>
              <span class="providers-muted">
                {{ hostModelCount(provider) }} {{ hostModelCount(provider) === 1 ? "model" : "models" }}
              </span>
              <div
                v-if="provider.configurable"
                class="providers-exec-toggle"
                role="group"
                :aria-label="`Execution target for ${provider.name}`"
              >
                <button
                  type="button"
                  class="providers-exec-btn"
                  :class="{ active: provider.execution === 'remote' }"
                  :aria-pressed="provider.execution === 'remote'"
                  :disabled="updatingExecution === provider.id"
                  @click="setRemoteExecution(provider, 'remote')"
                >
                  Remote
                </button>
                <button
                  type="button"
                  class="providers-exec-btn"
                  :class="{ active: provider.execution === 'host' }"
                  :aria-pressed="provider.execution === 'host'"
                  :disabled="updatingExecution === provider.id"
                  @click="setRemoteExecution(provider, 'host')"
                >
                  Proxy
                </button>
              </div>
              <span v-else class="providers-muted">Proxy</span>
            </li>
          </ul>
        </section>

        <section v-if="builtIn.length" class="providers-group">
          <h4>Built-in</h4>
          <ul class="providers-list">
            <li v-for="provider in builtIn" :key="provider.id" class="providers-row">
              <span class="providers-glyph i-codicon-package" aria-hidden="true" />
              <span class="providers-row-main"
                ><strong>{{ provider.id === "deepseek" ? "DeepSeek" : provider.id }}</strong></span
              >
              <span class="providers-muted"
                >{{ provider.count }} {{ provider.count === 1 ? "model" : "models" }}</span
              >
            </li>
          </ul>
        </section>
      </template>
    </template>

    <ProviderEditor
      v-else
      :key="page.kind === 'edit' ? page.provider.revision : 'create'"
      :provider="page.kind === 'edit' ? page.provider : undefined"
      @cancel="navigate({ kind: 'list' })"
      @saved="saved"
      @removed="removed"
    />
  </section>
</template>

<style scoped>
.model-providers {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  min-height: 0;
  color: var(--fg);
  padding: 4px 12px 10px;
}
.providers-page-heading {
  display: flex;
  flex: none;
  align-items: center;
  gap: 8px;
  margin-bottom: 14px;
}
.providers-heading-copy {
  flex: 1;
  min-width: 0;
}
.providers-heading-copy h3 {
  margin: 0;
  color: var(--strong);
  font-size: 17px;
  font-weight: 600;
  line-height: 24px;
  overflow-wrap: anywhere;
}
.providers-heading-copy h3:focus {
  outline: none;
}
.providers-page-heading > .primary-button {
  display: inline-flex;
  gap: 6px;
  align-items: center;
  white-space: nowrap;
}
.providers-group {
  margin: 18px 0 0;
}
.providers-group h4 {
  margin: 0 0 8px;
  font-size: 12px;
  font-weight: 600;
  color: var(--muted);
}
.providers-list {
  margin: 0;
  padding: 0;
  border: 1px solid var(--border);
  border-radius: 4px;
  list-style: none;
}
.providers-list li + li {
  border-top: 1px solid var(--border);
}
.providers-row {
  display: flex;
  width: 100%;
  align-items: center;
  gap: 10px;
  min-height: 44px;
  padding: 6px 12px;
  text-align: start;
}
button.providers-row:hover {
  background: var(--hover);
}
.providers-row-main {
  display: grid;
  flex: 1;
  min-width: 0;
  gap: 2px;
  overflow-wrap: anywhere;
}
.providers-row-main strong {
  color: var(--strong);
  font-weight: 600;
}
.providers-row .providers-muted {
  font-size: 12px;
}
.providers-glyph {
  font-size: 16px;
  color: var(--muted);
}
.providers-empty {
  margin: 0;
  padding: 14px 12px;
  border: 1px dashed var(--border);
  border-radius: 4px;
  color: var(--muted);
}
.providers-muted {
  color: var(--muted);
}
.providers-error {
  margin-bottom: 12px;
}
.providers-exec-toggle {
  display: inline-flex;
  border: 1px solid var(--border);
  border-radius: 4px;
  overflow: hidden;
  flex-shrink: 0;
}
.providers-exec-btn {
  border: 0;
  background: transparent;
  color: var(--muted);
  font: inherit;
  font-size: 11px;
  padding: 2px 8px;
  cursor: pointer;
}
.providers-exec-btn.active {
  background: var(--accent);
  color: var(--accent-fg, #fff);
}
.providers-exec-btn:disabled {
  opacity: 0.6;
  cursor: default;
}
</style>
