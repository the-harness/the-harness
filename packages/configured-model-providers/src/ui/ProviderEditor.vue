<!-- UI reference skill: vscode-ui; revision: 4378eb0b965339a354d357fcb5ae33d2e10bf20e; components: SettingsEditor, InputBox, Button. Adaptation: baseUrl + apiKey only top-level form with automatic UUID provider ID, auto-derived display name, debounced catalog discovery, and pre-save star support. -->
<script setup lang="ts">
import { nextTick, onMounted, onScopeDispose, ref, useTemplateRef, watch } from "vue";
import {
  DiscoverModelsSchema,
  ModelProvidersContract,
  SaveProviderSchema,
  type ConfiguredModel,
  type ProviderProtocol,
  type ProviderSummary,
} from "../contract.ts";
import { ModelFavoritesRpcContract } from "@harness/model-favorites/contract";
import { RpcClientService } from "@harness/rpc";
import { Button, IconButton, Notice, SelectBox } from "@harness/ui-components-base";
import { useService } from "@harness/ui-di";
import ProviderModels from "./ProviderModels.vue";

const props = defineProps<{
  provider?: ProviderSummary;
}>();
const emit = defineEmits<{
  saved: [provider: ProviderSummary];
  removed: [provider: ProviderSummary];
  cancel: [];
}>();
const rpcClient = useService(RpcClientService);
const rpc = rpcClient.use(ModelProvidersContract);
const favoritesRpc = rpcClient.use(ModelFavoritesRpcContract);
const provider = props.provider;
const providerId = provider?.id ?? `local:${crypto.randomUUID()}`;
const name = ref(provider?.name ?? "");
const nameTouched = ref(Boolean(provider));
const baseUrl = ref(provider?.baseUrl ?? "");
const protocol = ref<ProviderProtocol>(provider?.protocol ?? "anthropic-messages");
const catalogUrl = ref(provider?.catalogUrl ?? "");

const protocolOptions = [
  { label: "Anthropic Messages", value: "anthropic-messages" },
  { label: "OpenAI Completions", value: "openai-completions" },
  { label: "OpenAI Responses", value: "openai-responses" },
  { label: "Azure OpenAI Responses", value: "azure-openai-responses" },
  { label: "Google Gemini", value: "google-generative-ai" },
  { label: "Google Vertex AI", value: "google-vertex" },
  { label: "AWS Bedrock Converse", value: "bedrock-converse-stream" },
  { label: "Mistral", value: "mistral-conversations" },
] as const;
const autoDiscover = ref(provider?.autoDiscover ?? true);
const apiKey = ref("");
const clearApiKey = ref(false);
const showApiKey = ref(false);
const models = ref<ConfiguredModel[]>(provider?.models.map((model) => ({ ...model })) ?? []);
const pendingStars = ref<string[]>([]);
const discovered = ref<ConfiguredModel[]>();
const loading = ref(false);
const saving = ref(false);
const removing = ref(false);
const confirmRemove = ref(false);
const error = ref("");
const discoveryError = ref("");
const errorAlert = useTemplateRef("errorAlert");
const baseUrlInput = useTemplateRef("baseUrlInput");

let discoverTimer: ReturnType<typeof setTimeout> | undefined;
let activeDiscovery: AbortController | undefined;
let discoverSeq = 0;

onScopeDispose(() => {
  clearTimeout(discoverTimer);
  activeDiscovery?.abort();
});

const GENERIC_SUBDOMAINS = new Set(["api", "www", "llm", "ai", "gateway", "proxy"]);

function deriveNameFromBaseUrl(raw: string): string | undefined {
  const parsed = URL.parse(raw.trim());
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

function credentials() {
  return clearApiKey.value ? "" : apiKey.value.trim() || undefined;
}

function connection() {
  return {
    protocol: protocol.value,
    baseUrl: baseUrl.value.trim(),
    catalogUrl: catalogUrl.value.trim() || undefined,
  };
}

function errorMessage(cause: unknown) {
  return cause instanceof Error ? cause.message : String(cause);
}

function announceError(message: string) {
  error.value = message;
  void nextTick(() => errorAlert.value?.focus());
}

async function fetchModels(explicit = true) {
  clearTimeout(discoverTimer);
  activeDiscovery?.abort();
  discoveryError.value = "";
  const parsed = DiscoverModelsSchema.safeParse({
    ...connection(),
    apiKey: credentials(),
    existing: provider && { id: provider.id, revision: provider.revision },
  });
  if (!parsed.success) {
    discovered.value = undefined;
    if (explicit) {
      discoveryError.value = parsed.error.issues[0]?.message ?? "Check URL and API key.";
    }
    loading.value = false;
    return;
  }
  const seq = ++discoverSeq;
  const controller = new AbortController();
  activeDiscovery = controller;
  loading.value = true;
  try {
    const result = await rpc.discover(parsed.data, controller.signal);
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
  if (derived) name.value = derived;
});

watch([protocol, baseUrl, catalogUrl, apiKey, clearApiKey], () => {
  clearTimeout(discoverTimer);
  error.value = "";
  const hasKey = Boolean(credentials()) || Boolean(provider?.hasApiKey && !clearApiKey.value);
  const parsed = hasKey
    ? DiscoverModelsSchema.safeParse({
        ...connection(),
        apiKey: credentials(),
        existing: provider && { id: provider.id, revision: provider.revision },
      })
    : undefined;
  if (!parsed?.success) {
    activeDiscovery?.abort();
    loading.value = false;
    discovered.value = undefined;
    discoveryError.value = "";
    return;
  }
  discoverTimer = setTimeout(() => {
    void fetchModels(false);
  }, 350);
});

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
  if (saving.value || removing.value) return;
  const resolvedName = name.value.trim() || deriveNameFromBaseUrl(baseUrl.value) || providerId;
  const parsed = SaveProviderSchema.safeParse({
    ...connection(),
    id: providerId,
    name: resolvedName,
    apiKey: credentials(),
    revision: provider?.revision,
    autoDiscover: autoDiscover.value,
    models: models.value,
  });
  if (!parsed.success) {
    announceError(parsed.error.issues[0]?.message ?? "Check the provider settings.");
    return;
  }
  saving.value = true;
  error.value = "";
  try {
    const saved = await rpc.save(parsed.data);
    if (!provider && pendingStars.value.length) {
      await Promise.allSettled(
        pendingStars.value.map((modelId) =>
          favoritesRpc.set({
            model: { provider: saved.id, id: `${saved.id}/${modelId}` },
            starred: true,
          }),
        ),
      );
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
    await rpc.remove({ id: provider.id, revision: provider.revision });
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
</script>

<template>
  <form class="provider-form" novalidate @submit.prevent="save">
    <fieldset class="connection-grid" :disabled="saving || removing" aria-label="Connection settings">
      <label class="field-wide">
        <span>API base URL</span>
        <input
          ref="baseUrlInput"
          v-model="baseUrl"
          type="url"
          required
          placeholder="https://api.example.com/v1"
          autocomplete="off"
          spellcheck="false"
        />
      </label>

      <div class="provider-key field-wide">
        <label>
          <span>API key</span>
          <span class="key-input">
            <input
              v-model="apiKey"
              :type="showApiKey ? 'text' : 'password'"
              :disabled="clearApiKey"
              :placeholder="
                clearApiKey
                  ? 'Key will be removed'
                  : provider?.hasApiKey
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
        </label>
        <div v-if="provider?.hasApiKey" class="key-actions">
          <Button variant="text" @click="toggleClear">
            {{ clearApiKey ? "Keep saved key" : "Clear saved key" }}
          </Button>
        </div>
      </div>

      <label class="field-wide">
        <span>Protocol</span>
        <SelectBox v-model="protocol" :options="protocolOptions" aria-label="Protocol" />
      </label>

      <details
        class="provider-advanced field-wide"
        :open="Boolean(provider?.catalogUrl || provider?.autoDiscover === false)"
      >
        <summary>Advanced</summary>
        <div class="advanced-grid">
          <label>
            <span>Display name</span>
            <input
              v-model="name"
              placeholder="Auto"
              autocomplete="off"
              @input="nameTouched = true"
            />
          </label>
          <label>
            <span>Catalog URL</span>
            <input
              v-model="catalogUrl"
              type="url"
              placeholder="https://.../models"
              autocomplete="off"
              spellcheck="false"
            />
          </label>
          <label class="catalog-mode">
            <input v-model="autoDiscover" type="checkbox" />
            <span>Auto-load model catalog</span>
          </label>
        </div>
      </details>
    </fieldset>

    <ProviderModels
      v-model="models"
      v-model:pending-stars="pendingStars"
      :provider-id="provider?.id"
      :discovered="discovered"
      :automatic="autoDiscover"
      :default-protocol="protocol"
      :loading="loading"
      :error="discoveryError"
      @fetch="fetchModels(true)"
    />

    <Notice v-if="error" ref="errorAlert" severity="error" class="provider-error" tabindex="-1">{{
      error
    }}</Notice>
    <footer class="provider-footer">
      <template v-if="confirmRemove">
        <p role="status" class="provider-remove-copy">
          Delete {{ provider?.name || provider?.id }}?
        </p>
        <Button :disabled="removing" @click="confirmRemove = false">Keep</Button>
        <Button class="provider-delete" :disabled="removing" @click="remove">
          {{ removing ? "Deleting…" : "Confirm Delete" }}
        </Button>
      </template>
      <template v-else>
        <Button
          v-if="provider"
          class="provider-delete"
          variant="text"
          :disabled="saving"
          @click="confirmRemove = true"
        >
          Delete Provider
        </Button>
        <span class="provider-footer-spacer" />
        <Button :disabled="saving" @click="emit('cancel')">Cancel</Button>
        <Button variant="primary" type="submit" :disabled="saving">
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
.connection-grid label {
  display: grid;
  gap: 5px;
  align-content: start;
  min-width: 0;
}
.connection-grid label > span:first-child {
  font-weight: 500;
}
.connection-grid input:not([type="checkbox"]) {
  width: 100%;
  min-width: 0;
  min-height: 30px;
  padding: 4px 8px;
  border: 1px solid var(--control-border);
  border-radius: 3px;
  background: var(--input);
  color: var(--fg);
}
.connection-grid input:read-only,
.connection-grid input:disabled {
  color: var(--muted);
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
.key-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 3px;
}
.key-actions > .text-button {
  margin: 2px -4px -8px 0;
  font-size: 12px;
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
.advanced-grid label {
  display: grid;
  gap: 5px;
  min-width: 0;
}
.advanced-grid .catalog-mode {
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
