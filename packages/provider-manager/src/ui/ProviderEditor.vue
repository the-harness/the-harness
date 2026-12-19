<!-- UI reference skill: vscode-ui; revision: 4378eb0b965339a354d357fcb5ae33d2e10bf20e; components: SettingsEditor, InputBox, Button. Adaptation: baseUrl + apiKey only top-level form with automatic UUID provider ID, auto-derived display name, debounced catalog discovery, and pre-save star support. -->
<script setup lang="ts">
import { computed, nextTick, onMounted, onScopeDispose, ref, useId, useTemplateRef, watch } from "vue";
import { brand } from "@harness/brand";
import type { ModelId, ModelProviderId } from "@harness/model";
import type { ConfiguredModel } from "../contract.ts";
import { ModelFavoritesRpcContract } from "@harness/model-favorites/contract";
import { UiProviderManagerService, type ConfiguredProviderInfo } from "./index.ts";
import { RpcClientService } from "@harness/rpc";
import { Button, IconButton, Notice, SelectBox, preventCompositionSubmit } from "@harness/ui-components-base";
import { useService } from "@harness/ui-di";
import { UiNotificationService } from "@harness/ui-notifications";
import ProviderModels from "./ProviderModels.vue";

const props = defineProps<{
  readonly type?: string;
  readonly provider?: ConfiguredProviderInfo;
}>();
const emit = defineEmits<{
  saved: [provider: ConfiguredProviderInfo];
  removed: [provider: ConfiguredProviderInfo];
  cancel: [];
  busy: [value: boolean];
}>();
const providerManager = useService(UiProviderManagerService);
const rpcClient = useService(RpcClientService);
const favoritesRpc = rpcClient.use(ModelFavoritesRpcContract);
const notifications = useService(UiNotificationService);
const provider = props.provider;
const providerConfig = provider?.config;
const hasSavedApiKey = Boolean(providerConfig?.apiKey);
const apiKeyInputId = useId();
const providerId = provider?.id ?? brand<ModelProviderId>(`local:${crypto.randomUUID()}`);
function defaultDisplayName(type: string): string {
  return providerManager.types.value.find((item) => item.type === type)?.name ?? "";
}

const currentType = ref(provider?.type ?? props.type ?? providerManager.types.value[0]?.type ?? "");
const contribution = computed(() => providerManager.contributions.get(currentType.value));
const typeOptions = computed(() =>
  providerManager.types.value.map((item) => ({ label: item.name, value: item.type })),
);
const extraConfig = ref<Record<string, unknown>>({
  ...(contribution.value?.defaultConfig ?? {}),
  ...(providerConfig ?? {}),
});
const name = ref(provider?.name ?? defaultDisplayName(currentType.value));
const nameTouched = ref(Boolean(provider));
const baseUrl = ref(typeof providerConfig?.baseUrl === "string" ? providerConfig.baseUrl : "");
const autoDiscover = computed(() =>
  Boolean(extraConfig.value.autoDiscover && contribution.value?.discover),
);
const apiKey = ref("");
const clearApiKey = ref(false);
const showApiKey = ref(false);
const models = ref<ConfiguredModel[]>(
  Array.isArray(providerConfig?.models)
    ? (providerConfig.models as ConfiguredModel[]).map((model) => ({ ...model }))
    : [],
);
const pendingStars = ref<ModelId[]>([]);
const addingModel = ref(false);
const discovered = ref<ConfiguredModel[]>();
const loading = ref(false);
const saving = ref(false);
const removing = ref(false);
const confirmRemove = ref(false);
const error = ref("");
const discoveryError = ref("");
const errorAlert = useTemplateRef("errorAlert");
const baseUrlInput = useTemplateRef("baseUrlInput");
const deleteProviderButton = useTemplateRef("deleteProviderButton");
const keepProviderButton = useTemplateRef("keepProviderButton");

watch([saving, removing], ([isSaving, isRemoving]) => emit("busy", isSaving || isRemoving), {
  flush: "sync",
});

let discoverTimer: ReturnType<typeof setTimeout> | undefined;
let activeDiscovery: AbortController | undefined;
let discoverSeq = 0;

onScopeDispose(() => {
  clearTimeout(discoverTimer);
  activeDiscovery?.abort();
});

const GENERIC_SUBDOMAINS = new Set(["api", "www", "llm", "ai", "gateway", "proxy"]);

function normalizeBaseUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed) && !/^[^/:?#]+:\d+(?:[/?#]|$)/.test(trimmed)) {
    return trimmed;
  }
  return `https://${trimmed}`;
}

function deriveNameFromBaseUrl(raw: string): string | undefined {
  const parsed = URL.parse(normalizeBaseUrl(raw));
  if (!parsed || (parsed.protocol !== "http:" && parsed.protocol !== "https:")) return undefined;
  const hostname = parsed.hostname.toLowerCase();
  if (!hostname) return undefined;
  if (hostname === "localhost" || hostname.includes(":") || /^\d+(?:\.\d+){3}$/.test(hostname)) {
    return parsed.host || hostname;
  }
  const labels = hostname.split(".").filter(Boolean);
  while (labels.length > 2 && GENERIC_SUBDOMAINS.has(labels[0]!)) {
    labels.shift();
  }
  const primary = labels[0] ?? hostname;
  const formatted = primary
    .split(/[-_]+/)
    .filter(Boolean)
    .map((part) => part[0]!.toUpperCase() + part.slice(1))
    .join(" ");
  const title = formatted || parsed.host || hostname;
  return parsed.port ? `${title}:${parsed.port}` : title;
}

const savedApiKey = typeof providerConfig?.apiKey === "string" ? providerConfig.apiKey : undefined;

function resolvedApiKey() {
  if (clearApiKey.value) return undefined;
  return apiKey.value.trim() || savedApiKey;
}

function formatIssues(issues: readonly unknown[]): string | undefined {
  const messages = issues
    .map((issue) => (issue && typeof issue === "object" && "message" in issue ? String(issue.message) : ""))
    .filter(Boolean);
  return messages.length ? messages.join(" ") : undefined;
}

function errorMessage(cause: unknown) {
  if (cause && typeof cause === "object" && "issues" in cause && Array.isArray(cause.issues)) {
    const formatted = formatIssues(cause.issues);
    if (formatted) return formatted;
  }
  const message = cause instanceof Error ? cause.message : String(cause);
  const trimmed = message.trim();
  if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        const formatted = formatIssues(parsed);
        if (formatted) return formatted;
      }
    } catch {
      // Fall through to raw message
    }
  }
  return message;
}

function announceError(message: string) {
  error.value = message;
  void nextTick(() => errorAlert.value?.focus());
}

async function fetchModels(explicit = true) {
  clearTimeout(discoverTimer);
  activeDiscovery?.abort();
  discoveryError.value = "";
  const discover = contribution.value?.discover;
  if (!discover) {
    discovered.value = undefined;
    loading.value = false;
    return;
  }
  const trimmedUrl = normalizeBaseUrl(baseUrl.value);
  if (contribution.value?.baseUrlRequired && !trimmedUrl) {
    discovered.value = undefined;
    if (explicit) discoveryError.value = "Enter an API base URL.";
    loading.value = false;
    return;
  }
  const seq = ++discoverSeq;
  const controller = new AbortController();
  activeDiscovery = controller;
  loading.value = true;
  try {
    const result = await discover({
      type: currentType.value,
      baseUrl: trimmedUrl,
      apiKey: resolvedApiKey(),
      config: extraConfig.value,
      existing: provider && { id: provider.id, revision: provider.revision },
      signal: controller.signal,
    });
    if (seq === discoverSeq && !controller.signal.aborted) {
      discovered.value = result;
    }
  } catch (cause) {
    if (seq === discoverSeq && !controller.signal.aborted) {
      discovered.value = undefined;
      discoveryError.value = errorMessage(cause);
    }
  } finally {
    if (seq === discoverSeq) {
      loading.value = false;
    }
  }
}

watch(baseUrl, (next) => {
  if (provider || nameTouched.value) return;
  const derived = deriveNameFromBaseUrl(next);
  name.value = derived ?? defaultDisplayName(currentType.value);
});

function scheduleDiscovery() {
  clearTimeout(discoverTimer);
  activeDiscovery?.abort();
  discoverSeq++;
  loading.value = false;
  discoveryError.value = "";
  error.value = "";
  if (!autoDiscover.value || !contribution.value?.discover) return;
  if (contribution.value.baseUrlRequired && !baseUrl.value.trim()) return;
  loading.value = true;
  discoverTimer = setTimeout(() => {
    void fetchModels(false);
  }, 350);
}

watch(currentType, (next) => {
  const defaults = contribution.value?.defaultConfig ?? {};
  extraConfig.value = {
    ...defaults,
    ...(typeof extraConfig.value.catalogUrl === "string" && extraConfig.value.catalogUrl
      ? { catalogUrl: extraConfig.value.catalogUrl }
      : {}),
    ...(typeof extraConfig.value.autoDiscover === "boolean"
      ? { autoDiscover: extraConfig.value.autoDiscover }
      : {}),
  };
  if (!provider && !nameTouched.value && !baseUrl.value.trim()) {
    name.value = defaultDisplayName(next);
  }
  discovered.value = undefined;
  scheduleDiscovery();
});

watch([baseUrl, apiKey, clearApiKey, extraConfig], () => {
  discovered.value = undefined;
  scheduleDiscovery();
}, { deep: true });

onMounted(() => {
  if (!provider) {
    void nextTick(() => baseUrlInput.value?.focus());
    return;
  }
  if (autoDiscover.value) {
    void fetchModels(false);
  }
});

async function save() {
  if (saving.value || removing.value || addingModel.value) return;
  const trimmedUrl = normalizeBaseUrl(baseUrl.value);
  const typeLabel = providerManager.types.value.find((item) => item.type === currentType.value)?.name;
  const resolvedName = name.value.trim() || (trimmedUrl ? deriveNameFromBaseUrl(trimmedUrl) : undefined) || typeLabel || providerId;
  const resolvedKey = resolvedApiKey();
  const nextConfig: Record<string, unknown> = {
    ...extraConfig.value,
    ...(trimmedUrl ? { baseUrl: trimmedUrl } : {}),
    ...(resolvedKey ? { apiKey: resolvedKey } : {}),
    models: models.value,
  };
  if (!trimmedUrl) delete nextConfig.baseUrl;
  if (!resolvedKey) delete nextConfig.apiKey;
  saving.value = true;
  error.value = "";
  try {
    const saved = await providerManager.save({
      id: providerId,
      type: currentType.value,
      name: resolvedName,
      config: nextConfig,
      revision: provider?.revision,
    });
    if (!provider && pendingStars.value.length) {
      const availableIds = new Set([
        ...models.value,
        ...(autoDiscover.value ? discovered.value ?? [] : []),
      ].map(({ id }) => id));
      const results = await Promise.allSettled(
        pendingStars.value.filter((modelId) => availableIds.has(modelId)).map((modelId) =>
          favoritesRpc.set({
            model: { provider: saved.id, id: brand<ModelId>(`${saved.id}/${modelId}`) },
            starred: true,
          }),
        ),
      );
      if (results.some((result) => result.status === "rejected")) {
        notifications.error("Provider saved, but some model stars could not be saved.");
      }
    }
    emit("saved", saved);
  } catch (cause) {
    announceError(errorMessage(cause));
  } finally {
    saving.value = false;
  }
}

async function remove() {
  if (!provider || removing.value) return;
  removing.value = true;
  error.value = "";
  try {
    await providerManager.remove(provider.id, provider.revision);
    emit("removed", provider);
  } catch (cause) {
    confirmRemove.value = false;
    announceError(errorMessage(cause));
  } finally {
    removing.value = false;
  }
}

function toggleClear() {
  clearApiKey.value = !clearApiKey.value;
  if (clearApiKey.value) apiKey.value = "";
}

function confirmDeletion() {
  confirmRemove.value = true;
  void nextTick(() => keepProviderButton.value?.$el.focus());
}

function keepProvider() {
  confirmRemove.value = false;
  void nextTick(() => deleteProviderButton.value?.$el.focus());
}
</script>

<template>
  <form class="provider-form" novalidate @keydown="preventCompositionSubmit" @submit.prevent="save">
    <fieldset class="connection-grid" :disabled="saving || removing" aria-label="Connection settings">
      <label class="field-wide">
        <span>API base URL</span>
        <input
          ref="baseUrlInput"
          v-model="baseUrl"
          type="url"
          :required="Boolean(contribution?.baseUrlRequired)"
          :placeholder="contribution?.baseUrlPlaceholder ?? 'https://api.example.com/v1'"
          autocomplete="off"
          spellcheck="false"
        />
      </label>

      <div class="provider-key field-wide">
        <div class="key-header">
          <label :for="apiKeyInputId">API key</label>
          <Button v-if="hasSavedApiKey" variant="text" class="key-clear" @click="toggleClear">
            {{ clearApiKey ? "Keep saved key" : "Clear saved key" }}
          </Button>
        </div>
        <span class="key-input">
          <input
            :id="apiKeyInputId"
            v-model="apiKey"
            :type="showApiKey ? 'text' : 'password'"
            :disabled="clearApiKey"
            :placeholder="
              clearApiKey
                ? 'Key will be removed'
                : hasSavedApiKey
                  ? 'Saved · enter replacement'
                  : 'sk-...'
            "
            autocomplete="new-password"
            spellcheck="false"
          />
          <IconButton
            class="key-eye"
            :disabled="clearApiKey || !apiKey"
            :icon="showApiKey ? 'i-codicon-eye-closed' : 'i-codicon-eye'"
            :label="showApiKey ? 'Hide API key' : 'Show API key'"
            @click="showApiKey = !showApiKey"
          />
        </span>
      </div>

      <label v-if="typeOptions.length > 1" class="field-wide">
        <span>Provider type</span>
        <SelectBox v-model="currentType" :options="typeOptions" aria-label="Provider type" />
      </label>

      <details
        class="provider-advanced field-wide"
        :open="Boolean(providerConfig?.catalogUrl || providerConfig?.autoDiscover === false)"
      >
        <summary>Advanced</summary>
        <div class="advanced-grid">
          <label>
            <span>Display name</span>
            <input
              v-model="name"
              :placeholder="defaultDisplayName(currentType) || 'Provider name'"
              autocomplete="off"
              @input="nameTouched = true"
            />
          </label>
          <component
            :is="contribution.advanced"
            v-if="contribution?.advanced"
            :type="currentType"
            :config="extraConfig"
            :provider="provider"
            @update:config="extraConfig = $event"
          />
        </div>
      </details>
    </fieldset>

    <fieldset class="model-settings" :disabled="saving || removing" aria-label="Model settings">
      <ProviderModels
        v-model="models"
        v-model:pending-stars="pendingStars"
        v-model:adding="addingModel"
        :provider-id="provider?.id"
        :discovered="discovered"
        :automatic="autoDiscover"
        :can-discover="Boolean(contribution?.discover)"
        :default-protocol="currentType"
        :loading="loading"
        :error="discoveryError"
        @fetch="fetchModels(true)"
      />
    </fieldset>

    <Notice v-if="error" ref="errorAlert" severity="error" class="provider-error" tabindex="-1">{{
      error
    }}</Notice>
    <footer class="provider-footer">
      <template v-if="confirmRemove">
        <p role="status" class="provider-remove-copy">
          Delete {{ provider?.name || provider?.id }}?
        </p>
        <Button ref="keepProviderButton" :disabled="removing" @click="keepProvider">Keep</Button>
        <Button class="provider-delete" :disabled="removing" @click="remove">
          {{ removing ? "Deleting…" : "Confirm Delete" }}
        </Button>
      </template>
      <template v-else>
        <Button
          v-if="provider"
          ref="deleteProviderButton"
          class="provider-delete"
          variant="text"
          :disabled="saving"
          @click="confirmDeletion"
        >
          Delete Provider
        </Button>
        <span class="provider-footer-spacer" />
        <Button :disabled="saving" @click="emit('cancel')">Cancel</Button>
        <Button variant="primary" type="submit" :disabled="saving || addingModel">
          {{ saving ? "Saving…" : provider ? "Save Changes" : "Add Provider" }}
        </Button>
      </template>
    </footer>
  </form>
</template>

<style scoped>
.provider-form {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  gap: 14px;
  min-height: 0;
}
.model-settings {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  margin: 0;
  padding: 0;
  border: 0;
}
.connection-grid {
  display: grid;
  flex: none;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
  margin: 0;
  padding: 0;
  border: 0;
  min-inline-size: 0;
}
.field-wide {
  grid-column: 1 / -1;
}
.connection-grid :deep(label) {
  display: grid;
  gap: 5px;
  align-content: start;
  min-width: 0;
}
.connection-grid :deep(label > span:first-child) {
  font-weight: 500;
}
.connection-grid :deep(input:not([type="checkbox"])) {
  width: 100%;
  min-width: 0;
  min-height: 30px;
  padding: 4px 8px;
  border: 1px solid var(--control-border);
  border-radius: 3px;
  background: var(--input);
  color: var(--fg);
}
.connection-grid :deep(input:read-only),
.connection-grid :deep(input:disabled) {
  color: var(--muted);
}
.provider-key {
  display: grid;
  gap: 5px;
  align-content: start;
  min-width: 0;
}
.key-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.key-header label {
  font-weight: 500;
}
.key-clear {
  padding: 0;
  font-size: 12px;
  line-height: 1;
}
.key-input {
  position: relative;
  display: flex;
  align-items: center;
}
.key-input input {
  padding-right: 30px;
}
.key-eye {
  position: absolute;
  right: 4px;
  top: 50%;
  transform: translateY(-50%);
}
.provider-advanced {
  border: 1px solid var(--border);
  border-radius: 4px;
  padding: 6px 10px;
  background: var(--surface);
}
.provider-advanced summary {
  cursor: pointer;
  color: var(--muted);
  font-size: 12px;
  font-weight: 500;
  user-select: none;
}
.provider-advanced[open] summary {
  margin-bottom: 10px;
  color: var(--fg);
}
.advanced-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}
.advanced-grid :deep(label) {
  display: grid;
  gap: 5px;
  min-width: 0;
}
.advanced-grid :deep(.catalog-mode) {
  display: flex;
  grid-column: 1 / -1;
  align-items: center;
  gap: 8px;
  font-weight: 400;
}
.provider-footer {
  display: flex;
  flex: none;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  border-top: 1px solid var(--border);
  padding-top: 12px;
}
.provider-footer-spacer {
  flex: 1;
}
.provider-remove-copy {
  flex: 1;
  margin: 0;
}
.provider-delete {
  color: var(--red);
}
.provider-error {
  flex: none;
}
@media (max-width: 580px) {
  .connection-grid,
  .advanced-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
