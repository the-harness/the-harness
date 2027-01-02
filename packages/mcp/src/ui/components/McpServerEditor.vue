<!-- UI reference skill: vscode-ui; revision: 4378eb0b965339a354d357fcb5ae33d2e10bf20e; components: SettingsEditor, InputBox, Button, SelectBox, Radio. Adaptation: MCP server editor with Form/JSON mode, keyboard transport selection, command paste, and inline validation/secret masking. -->
<script setup lang="ts">
import { nextTick, ref, useTemplateRef, watch } from "vue";
import {
  SaveMcpServerSchema,
  TestMcpServerSchema,
  type McpServerSnapshot,
  type McpTestResult,
  type SaveMcpServer,
  type TestMcpServer,
} from "../../contract.ts";
import { Button, IconButton, Notice, SelectBox, Switch, preventCompositionSubmit } from "@harness/ui-components-base";
import { useService } from "@harness/ui-di";
import {
  createDraftFromServer,
  draftToJsonSnippet,
  formatArgsInput,
  isSensitiveKey,
  jsonSnippetToDraft,
  parseArgsInput,
  splitCommandLine,
  type McpFormDraft,
  type McpKeyValueRow,
} from "../form-helpers.ts";
import { UiMcpService } from "../service.ts";

const props = defineProps<{
  server?: McpServerSnapshot;
}>();

const emit = defineEmits<{
  saved: [server: McpServerSnapshot];
  removed: [server: McpServerSnapshot];
  cancel: [];
  busyChange: [busy: boolean];
}>();

const mcp = useService(UiMcpService);
const existing = props.server;

const mode = ref<"form" | "json">("form");
const draft = ref<McpFormDraft>(createDraftFromServer(existing));
const jsonText = ref(draftToJsonSnippet(draft.value));
const jsonError = ref("");

const showBearerToken = ref(false);
const showOAuthSecret = ref(false);
const saving = ref(false);
const removing = ref(false);
const testing = ref(false);
watch([saving, removing], () => emit("busyChange", saving.value || removing.value), { flush: "sync" });
const confirmRemove = ref(false);
const error = ref("");
const testResult = ref<McpTestResult>();
const errorAlert = useTemplateRef("errorAlert");
const deleteButton = useTemplateRef("deleteButton");
const keepButton = useTemplateRef("keepButton");
let testSequence = 0;
watch(
  [draft, jsonText],
  () => {
    testSequence++;
    testResult.value = undefined;
  },
  { deep: true, flush: "sync" },
);

const transportTabs = [
  { label: "Stdio", value: "stdio", icon: "i-codicon-terminal" },
  { label: "HTTP", value: "http", icon: "i-codicon-globe" },
  { label: "SSE", value: "sse", icon: "i-codicon-radio-tower" },
] as const;

const authOptions = [
  { label: "None", value: "none" },
  { label: "Bearer Token", value: "bearer" },
  { label: "OAuth 2.1", value: "oauth" },
] as const;

function kvValidationError(
  rows: readonly McpKeyValueRow[],
  label: string,
  caseSensitive = true,
): string | undefined {
  const seen = new Set<string>();
  for (const row of rows) {
    const k = row.key.trim();
    if (!k && row.value.length > 0) {
      return `${label}: enter a key for every value.`;
    }
    if (k) {
      const identity = caseSensitive ? k : k.toLowerCase();
      if (seen.has(identity)) return `${label}: duplicate key "${k}".`;
      seen.add(identity);
    }
  }
  return undefined;
}

function switchMode(next: "form" | "json") {
  if (next === mode.value) return;
  if (next === "json") {
    try {
      jsonText.value = draftToJsonSnippet(draft.value);
    } catch (cause) {
      announceError(cause instanceof Error ? cause.message : String(cause));
      return;
    }
    jsonError.value = "";
    mode.value = "json";
    return;
  }
  const parsed = jsonSnippetToDraft(jsonText.value, draft.value);
  if (!parsed.ok) {
    jsonError.value = parsed.error;
    return;
  }
  draft.value = parsed.draft;
  jsonError.value = "";
  mode.value = "form";
}

function navigateSegment(event: KeyboardEvent) {
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  const direction = event.key === "ArrowRight" || event.key === "ArrowDown" ? 1
    : event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 0;
  if (!direction && event.key !== "Home" && event.key !== "End") return;
  const buttons = [...(event.currentTarget as HTMLElement).querySelectorAll<HTMLButtonElement>("button:not(:disabled)")];
  const index = buttons.indexOf(event.target as HTMLButtonElement);
  if (index < 0) return;
  const next = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1
    : (index + direction + buttons.length) % buttons.length;
  event.preventDefault();
  event.stopPropagation();
  buttons[next]?.click();
  buttons[next]?.focus();
}

function handleCommandPaste(event: ClipboardEvent) {
  const pasted = event.clipboardData?.getData("text");
  if (!pasted || draft.value.argsText.trim()) return;
  try {
    const split = splitCommandLine(pasted);
    if (!split) return;
    event.preventDefault();
    draft.value.command = split.command;
    draft.value.argsText = formatArgsInput(split.args);
  } catch (cause) {
    event.preventDefault();
    announceError(cause instanceof Error ? cause.message : String(cause));
  }
}

function toRecord(rows: readonly McpKeyValueRow[]): Record<string, string> | undefined {
  const entries = rows
    .filter((row) => row.savedKey !== row.key.trim())
    .map((row) => [row.key.trim(), row.value] as const)
    .filter(([key]) => key.length > 0);
  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

function addKeyValueRow(event: MouseEvent, rows: McpKeyValueRow[]) {
  const section = (event.currentTarget as HTMLElement).closest(".kv-section");
  rows.push({ key: "", value: "" });
  void nextTick(() => section?.querySelector<HTMLInputElement>(".kv-row:last-child > input")?.focus());
}

function removeKeyValueRow(event: MouseEvent, rows: McpKeyValueRow[], index: number) {
  const section = (event.currentTarget as HTMLElement).closest(".kv-section");
  rows.splice(index, 1);
  void nextTick(() => {
    const inputs = section?.querySelectorAll<HTMLInputElement>(".kv-row > input");
    const next = inputs?.[Math.min(index, inputs.length - 1)];
    (next ?? section?.querySelector<HTMLButtonElement>(".kv-header button"))?.focus();
  });
}

function splitComma(raw: string): string[] {
  return raw
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
}

function parseOptionalInt(raw: string): number | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const num = Number(trimmed);
  return num;
}

function buildPayload(): SaveMcpServer {
  const d = draft.value;
  const resolvedName =
    d.name.trim() || (d.transport === "stdio" ? d.command.trim() : d.url.trim());
  const shared = {
    id: d.id.trim(),
    name: resolvedName,
    enabled: d.enabled,
    startupTimeoutMs: parseOptionalInt(d.startupTimeoutMs),
    toolTimeoutMs: parseOptionalInt(d.toolTimeoutMs),
    enabledTools: splitComma(d.enabledToolsText),
    disabledTools: splitComma(d.disabledToolsText),
    revision: existing?.revision,
  };

  if (d.transport === "stdio") {
    return {
      ...shared,
      transport: "stdio",
      command: d.command.trim(),
      args: parseArgsInput(d.argsText),
      cwd: d.cwd.trim() || undefined,
      env: toRecord(d.envRows),
      preserveEnvKeys: d.envRows.filter((row) => row.savedKey === row.key.trim()).map((row) => row.key.trim()),
    };
  }

  return {
    ...shared,
    transport: d.transport,
    url: d.url.trim(),
    headers: toRecord(d.headerRows),
    preserveHeaderKeys: d.headerRows.filter((row) => row.savedKey === row.key.trim()).map((row) => row.key.trim()),
    authMode: d.authMode,
    bearerToken: d.clearBearerToken ? undefined : d.bearerToken.trim() || undefined,
    clearBearerToken: d.clearBearerToken || undefined,
    oauth:
      d.authMode === "oauth"
        ? {
            clientId: d.oauthClientId.trim() || undefined,
            clientSecret: d.clearOAuthSecret ? undefined : d.oauthClientSecret.trim() || undefined,
            clearClientSecret: d.clearOAuthSecret || undefined,
            scopes: d.oauthScopesText.trim().split(/\s+/).filter(Boolean),
            callbackPort: parseOptionalInt(d.oauthCallbackPort),
          }
        : undefined,
  };
}

function syncDraftFromActiveMode(): boolean {
  if (mode.value === "json") {
    const parsed = jsonSnippetToDraft(jsonText.value, draft.value);
    if (!parsed.ok) {
      jsonError.value = parsed.error;
      announceError(parsed.error);
      return false;
    }
    draft.value = parsed.draft;
    jsonError.value = "";
  }
  if (draft.value.transport === "stdio") {
    try {
      parseArgsInput(draft.value.argsText);
    } catch (cause) {
      announceError(cause instanceof Error ? cause.message : String(cause));
      return false;
    }
  }
  const kvErr =
    draft.value.transport === "stdio"
      ? kvValidationError(draft.value.envRows, "Environment variables")
      : kvValidationError(draft.value.headerRows, "Headers", false);
  if (kvErr) {
    announceError(kvErr);
    return false;
  }
  return true;
}

function announceError(message: string) {
  error.value = message;
  void nextTick(() => errorAlert.value?.focus());
}

async function runTest() {
  error.value = "";
  testResult.value = undefined;
  if (!syncDraftFromActiveMode()) return;
  const payload = { ...buildPayload(), existingId: existing?.id } as TestMcpServer;
  const parsed = TestMcpServerSchema.safeParse(payload);
  if (!parsed.success) {
    announceError(parsed.error.issues[0]?.message ?? "Check the server configuration.");
    return;
  }
  testing.value = true;
  const sequence = ++testSequence;
  try {
    const result = await mcp.test(parsed.data);
    if (sequence === testSequence) testResult.value = result;
  } catch (cause) {
    if (sequence === testSequence) {
      announceError(cause instanceof Error ? cause.message : String(cause));
    }
  } finally {
    testing.value = false;
  }
}

async function save() {
  if (saving.value || removing.value) return;
  error.value = "";
  if (!syncDraftFromActiveMode()) return;
  const parsed = SaveMcpServerSchema.safeParse(buildPayload());
  if (!parsed.success) {
    announceError(parsed.error.issues[0]?.message ?? "Check the server configuration.");
    return;
  }
  saving.value = true;
  try {
    const saved = await mcp.save(parsed.data);
    emit("saved", saved);
  } catch (cause) {
    announceError(cause instanceof Error ? cause.message : String(cause));
  } finally {
    saving.value = false;
  }
}

async function remove() {
  if (!existing?.revision || removing.value) return;
  removing.value = true;
  error.value = "";
  try {
    await mcp.remove(existing.id, existing.revision);
    emit("removed", existing);
  } catch (cause) {
    confirmRemove.value = false;
    announceError(cause instanceof Error ? cause.message : String(cause));
  } finally {
    removing.value = false;
  }
}

function confirmDeletion() {
  confirmRemove.value = true;
  void nextTick(() => keepButton.value?.$el.focus());
}

function keepServer() {
  confirmRemove.value = false;
  void nextTick(() => deleteButton.value?.$el.focus());
}
</script>

<template>
  <form class="mcp-form" novalidate @keydown="preventCompositionSubmit" @submit.prevent="save">
    <div class="editor-toolbar">
      <div class="segmented" role="tablist" aria-label="Editor mode" @keydown="navigateSegment">
        <button
          type="button"
          role="tab"
          :aria-selected="mode === 'form'"
          :tabindex="mode === 'form' ? 0 : -1"
          :disabled="saving || removing"
          :class="{ active: mode === 'form' }"
          @click="switchMode('form')"
        >
          <span class="i-codicon-list-flat" aria-hidden="true" />
          Form
        </button>
        <button
          type="button"
          role="tab"
          :aria-selected="mode === 'json'"
          :tabindex="mode === 'json' ? 0 : -1"
          :disabled="saving || removing"
          :class="{ active: mode === 'json' }"
          @click="switchMode('json')"
        >
          <span class="i-codicon-json" aria-hidden="true" />
          JSON
        </button>
      </div>
      <span class="editor-hint">
        {{
          mode === "json"
            ? 'Paste { "mcpServers": { ... } } or a single server config'
            : "Tip: paste a full CLI command into Command to auto-split args"
        }}
      </span>
    </div>

    <div v-if="mode === 'json'" class="json-editor-wrap">
      <textarea
        v-model="jsonText"
        class="json-textarea"
        rows="14"
        spellcheck="false"
        aria-label="MCP JSON configuration"
        :disabled="saving || removing"
        placeholder='{
  "mcpServers": {
    "context7": {
      "command": "npx",
      "args": ["-y", "@upstash/context7-mcp"]
    }
  }
}'
      />
      <Notice v-if="jsonError && jsonError !== error" severity="error" variant="inline">{{ jsonError }}</Notice>
    </div>

    <fieldset
      v-else
      class="mcp-grid"
      :disabled="saving || removing"
      aria-label="MCP server settings"
    >
      <label class="field-wide">
        <span>Name</span>
        <input v-model="draft.name" placeholder="e.g. GitHub, Context7" autocomplete="off" />
      </label>

      <div class="field-wide">
        <span class="field-label">Transport</span>
        <div class="segmented" role="radiogroup" aria-label="Transport" @keydown="navigateSegment">
          <button
            v-for="tab in transportTabs"
            :key="tab.value"
            type="button"
            role="radio"
            :aria-checked="draft.transport === tab.value"
            :tabindex="draft.transport === tab.value ? 0 : -1"
            :class="{ active: draft.transport === tab.value }"
            @click="draft.transport = tab.value"
          >
            <span :class="tab.icon" aria-hidden="true" />
            {{ tab.label }}
          </button>
        </div>
      </div>

      <div class="field-wide mcp-switch-row">
        <span>Enabled</span>
        <Switch v-model="draft.enabled" aria-label="Enabled" />
      </div>

      <template v-if="draft.transport === 'stdio'">
        <label class="field-wide">
          <span>Command</span>
          <input
            v-model="draft.command"
            placeholder="npx, uvx, node, python..."
            autocomplete="off"
            spellcheck="false"
            @paste="handleCommandPaste"
          />
        </label>

        <label class="field-wide">
          <span>Arguments</span>
          <input
            v-model="draft.argsText"
            placeholder='-y @upstash/context7-mcp (or JSON array ["arg with spaces"])'
            autocomplete="off"
            spellcheck="false"
          />
        </label>

        <label class="field-wide">
          <span>Working directory (optional)</span>
          <input
            v-model="draft.cwd"
            placeholder="/path/to/workdir"
            autocomplete="off"
            spellcheck="false"
          />
        </label>

        <div class="field-wide kv-section">
          <div class="kv-header">
            <span>Environment variables</span>
            <Button type="button" variant="text" @click="addKeyValueRow($event, draft.envRows)">
              <span class="i-codicon-add" aria-hidden="true" /> Add variable
            </Button>
          </div>
          <div v-for="(row, index) in draft.envRows" :key="index" class="kv-row">
            <input v-model="row.key" :aria-label="`Environment variable ${index + 1} key`" placeholder="KEY" autocomplete="off" spellcheck="false" />
            <div class="key-input">
              <input
                v-model="row.value"
                :aria-label="`Environment variable ${index + 1} value`"
                :type="isSensitiveKey(row.key) && !row.reveal ? 'password' : 'text'"
                :placeholder="row.savedKey === row.key.trim() ? 'Saved · enter replacement' : 'value'"
                @input="row.savedKey = undefined"
                autocomplete="new-password"
                spellcheck="false"
              />
              <IconButton
                v-if="row.savedKey === row.key.trim()"
                class="key-eye"
                icon="i-codicon-clear-all"
                label="Clear saved value"
                @click="row.savedKey = undefined; row.value = ''"
              />
              <IconButton
                v-else-if="isSensitiveKey(row.key)"
                class="key-eye"
                :icon="row.reveal ? 'i-codicon-eye-closed' : 'i-codicon-eye'"
                :label="row.reveal ? 'Hide value' : 'Show value'"
                @click="row.reveal = !row.reveal"
              />
            </div>
            <IconButton
              icon="i-codicon-trash"
              label="Remove variable"
              @click="removeKeyValueRow($event, draft.envRows, index)"
            />
          </div>
        </div>
      </template>

      <template v-else>
        <label class="field-wide">
          <span>Server URL</span>
          <input
            v-model="draft.url"
            type="url"
            placeholder="https://mcp.example.com/mcp"
            autocomplete="off"
            spellcheck="false"
          />
        </label>

        <label class="field-wide">
          <span>Authentication</span>
          <SelectBox v-model="draft.authMode" :options="authOptions" aria-label="Authentication" />
        </label>

        <div v-if="draft.authMode === 'bearer'" class="field-wide secret-field">
          <label>
            <span>Bearer token</span>
            <span class="key-input">
              <input
                v-model="draft.bearerToken"
                :type="showBearerToken ? 'text' : 'password'"
                :disabled="draft.clearBearerToken"
                :placeholder="
                  draft.clearBearerToken
                    ? 'Token will be cleared'
                    : existing?.hasBearerToken
                      ? 'Saved · enter replacement'
                      : 'Enter bearer token'
                "
                autocomplete="new-password"
                spellcheck="false"
              />
              <IconButton
                class="key-eye"
                :disabled="draft.clearBearerToken || !draft.bearerToken"
                :icon="showBearerToken ? 'i-codicon-eye-closed' : 'i-codicon-eye'"
                :label="showBearerToken ? 'Hide token' : 'Show token'"
                @click="showBearerToken = !showBearerToken"
              />
            </span>
          </label>
          <div v-if="existing?.hasBearerToken" class="key-actions">
            <Button
              type="button"
              variant="text"
              @click="
                draft.clearBearerToken = !draft.clearBearerToken;
                if (draft.clearBearerToken) draft.bearerToken = '';
              "
            >
              {{ draft.clearBearerToken ? "Keep saved token" : "Clear saved token" }}
            </Button>
          </div>
        </div>

        <div v-if="draft.authMode === 'oauth'" class="field-wide oauth-grid">
          <label>
            <span>Client ID (optional, DCR used if empty)</span>
            <input
              v-model="draft.oauthClientId"
              placeholder="Auto (Dynamic Registration)"
              autocomplete="off"
            />
          </label>
          <div class="secret-field">
            <label>
              <span>Client Secret (optional)</span>
              <span class="key-input">
                <input
                  v-model="draft.oauthClientSecret"
                  :type="showOAuthSecret ? 'text' : 'password'"
                  :disabled="draft.clearOAuthSecret"
                  :placeholder="
                    draft.clearOAuthSecret
                      ? 'Secret will be cleared'
                      : existing?.oauth?.hasClientSecret
                        ? 'Saved · enter replacement'
                        : 'Optional'
                  "
                  autocomplete="new-password"
                  spellcheck="false"
                />
                <IconButton
                  class="key-eye"
                  :disabled="draft.clearOAuthSecret || !draft.oauthClientSecret"
                  :icon="showOAuthSecret ? 'i-codicon-eye-closed' : 'i-codicon-eye'"
                  :label="showOAuthSecret ? 'Hide secret' : 'Show secret'"
                  @click="showOAuthSecret = !showOAuthSecret"
                />
              </span>
            </label>
            <div v-if="existing?.oauth?.hasClientSecret" class="key-actions">
              <Button
                type="button"
                variant="text"
                @click="
                  draft.clearOAuthSecret = !draft.clearOAuthSecret;
                  if (draft.clearOAuthSecret) draft.oauthClientSecret = '';
                "
              >
                {{ draft.clearOAuthSecret ? "Keep saved secret" : "Clear saved secret" }}
              </Button>
            </div>
          </div>
          <label>
            <span>Scopes (space-separated, optional)</span>
            <input v-model="draft.oauthScopesText" placeholder="read write" autocomplete="off" />
          </label>
          <label>
            <span>Callback port (optional)</span>
            <input
              :value="draft.oauthCallbackPort"
              type="number"
              placeholder="Auto"
              @input="draft.oauthCallbackPort = ($event.target as HTMLInputElement).value"
            />
          </label>
        </div>

        <div class="field-wide kv-section">
          <div class="kv-header">
            <span>Custom headers</span>
            <Button
              type="button"
              variant="text"
              @click="addKeyValueRow($event, draft.headerRows)"
            >
              <span class="i-codicon-add" aria-hidden="true" /> Add header
            </Button>
          </div>
          <div v-for="(row, index) in draft.headerRows" :key="index" class="kv-row">
            <input
              v-model="row.key"
              :aria-label="`Header ${index + 1} name`"
              placeholder="Header-Name"
              autocomplete="off"
              spellcheck="false"
            />
            <div class="key-input">
              <input
                v-model="row.value"
                :aria-label="`Header ${index + 1} value`"
                :type="isSensitiveKey(row.key) && !row.reveal ? 'password' : 'text'"
                :placeholder="row.savedKey === row.key.trim() ? 'Saved · enter replacement' : 'value'"
                @input="row.savedKey = undefined"
                autocomplete="off"
                spellcheck="false"
              />
              <IconButton
                v-if="row.savedKey === row.key.trim()"
                class="key-eye"
                icon="i-codicon-clear-all"
                label="Clear saved value"
                @click="row.savedKey = undefined; row.value = ''"
              />
              <IconButton
                v-else-if="isSensitiveKey(row.key)"
                class="key-eye"
                :icon="row.reveal ? 'i-codicon-eye-closed' : 'i-codicon-eye'"
                :label="row.reveal ? 'Hide value' : 'Show value'"
                @click="row.reveal = !row.reveal"
              />
            </div>
            <IconButton
              icon="i-codicon-trash"
              label="Remove header"
              @click="removeKeyValueRow($event, draft.headerRows, index)"
            />
          </div>
        </div>
      </template>

      <details class="mcp-advanced field-wide">
        <summary>Advanced</summary>
        <div class="advanced-grid">
          <label>
            <span>Startup timeout (ms)</span>
            <input
              :value="draft.startupTimeoutMs"
              type="number"
              placeholder="30000"
              @input="draft.startupTimeoutMs = ($event.target as HTMLInputElement).value"
            />
          </label>
          <label>
            <span>Tool timeout (ms)</span>
            <input
              :value="draft.toolTimeoutMs"
              type="number"
              placeholder="60000"
              @input="draft.toolTimeoutMs = ($event.target as HTMLInputElement).value"
            />
          </label>
          <label class="field-wide">
            <span>Enabled tools (comma-separated, optional)</span>
            <input v-model="draft.enabledToolsText" placeholder="All tools enabled if empty" />
          </label>
          <label class="field-wide">
            <span>Disabled tools (comma-separated, optional)</span>
            <input v-model="draft.disabledToolsText" placeholder="tool_a, tool_b" />
          </label>
        </div>
      </details>
    </fieldset>

    <div v-if="testResult" class="test-banner">
      <Notice
        :severity="testResult.ok ? 'success' : testResult.needsAuth ? 'warning' : 'error'"
        variant="banner"
      >
        <template v-if="testResult.ok">
          Connected in {{ testResult.latencyMs }}ms · {{ testResult.toolCount }} tools,
          {{ testResult.resourceCount }} resources, {{ testResult.promptCount }} prompts
        </template>
        <template v-else-if="testResult.needsAuth">
          Server requires authorization. Save and click "Sign in" to authenticate.
        </template>
        <template v-else>
          {{ testResult.error ?? "Connection test failed." }}
        </template>
      </Notice>
    </div>

    <Notice v-if="error" ref="errorAlert" severity="error" class="form-error" tabindex="-1">{{
      error
    }}</Notice>

    <footer class="form-footer">
      <template v-if="confirmRemove">
        <p role="status" class="remove-copy">Delete {{ existing?.name || existing?.id }}?</p>
        <Button ref="keepButton" type="button" :disabled="removing" @click="keepServer">Keep</Button>
        <Button type="button" class="danger-btn" :disabled="removing" @click="remove">
          {{ removing ? "Deleting…" : "Confirm Delete" }}
        </Button>
      </template>
      <template v-else>
        <Button type="button" :disabled="testing || saving || removing" @click="runTest">
          {{ testing ? "Testing…" : "Test Connection" }}
        </Button>
        <Button
          v-if="existing"
          ref="deleteButton"
          type="button"
          variant="text"
          class="danger-btn"
          :disabled="saving || removing"
          @click="confirmDeletion"
        >
          Delete
        </Button>
        <span class="footer-spacer" />
        <Button type="button" :disabled="saving || removing" @click="emit('cancel')">Cancel</Button>
        <Button type="submit" variant="primary" :disabled="saving || removing">
          {{ saving ? "Saving…" : existing ? "Save Changes" : "Add Server" }}
        </Button>
      </template>
    </footer>
  </form>
</template>

<style scoped>
.mcp-form {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  gap: 14px;
  min-height: 0;
}
.editor-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.editor-hint {
  font-size: 12px;
  color: var(--muted);
}
.segmented {
  display: inline-flex;
  border: 1px solid var(--control-border);
  border-radius: 4px;
  background: var(--surface);
  overflow: hidden;
}
.segmented button {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 28px;
  padding: 0 10px;
  font-size: 12px;
  color: var(--muted);
  border: 0;
  background: transparent;
  cursor: pointer;
}
.segmented button + button {
  border-left: 1px solid var(--control-border);
}
.segmented button:hover {
  color: var(--fg);
  background: var(--hover);
}
.segmented button.active {
  color: var(--strong);
  background: var(--hover);
  font-weight: 600;
}
.json-editor-wrap {
  display: grid;
  gap: 8px;
}
.json-textarea {
  width: 100%;
  box-sizing: border-box;
  min-height: 260px;
  padding: 10px;
  border: 1px solid var(--control-border);
  border-radius: 4px;
  background: var(--input);
  color: var(--fg);
  font-family: var(--font-mono, monospace);
  font-size: 12px;
  line-height: 1.5;
  resize: vertical;
}
.json-textarea:focus {
  outline: 1px solid var(--accent);
  border-color: var(--accent);
}
.mcp-grid {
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
.field-label {
  display: block;
  margin-bottom: 5px;
  font-weight: 500;
}
.mcp-grid label {
  display: grid;
  gap: 5px;
  align-content: start;
  min-width: 0;
}
.mcp-grid label > span:first-child {
  font-weight: 500;
}
.mcp-grid input:not([type="checkbox"]) {
  width: 100%;
  min-width: 0;
  min-height: 30px;
  box-sizing: border-box;
  padding: 4px 8px;
  border: 1px solid var(--control-border);
  border-radius: 3px;
  background: var(--input);
  color: var(--fg);
  font: inherit;
}
.mcp-grid input:disabled {
  color: var(--muted);
}
.mcp-grid input:focus {
  outline: 1px solid var(--accent);
  border-color: var(--accent);
}
.mcp-switch-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 2px 0;
}
.kv-section {
  display: grid;
  gap: 8px;
}
.kv-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-weight: 500;
}
.kv-row {
  display: grid;
  grid-template-columns: 1fr 1fr auto;
  gap: 8px;
  align-items: center;
}
.secret-field {
  display: grid;
  gap: 6px;
}
.key-input {
  position: relative;
  display: flex;
  align-items: center;
}
.key-input input {
  width: 100%;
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
  justify-content: flex-end;
}
.oauth-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}
.mcp-advanced {
  border: 1px solid var(--border);
  border-radius: 4px;
  padding: 6px 10px;
  background: var(--surface);
}
.mcp-advanced summary {
  cursor: pointer;
  font-size: 12px;
  font-weight: 500;
  color: var(--muted);
  user-select: none;
}
.mcp-advanced[open] summary {
  margin-bottom: 10px;
  color: var(--fg);
}
.advanced-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}
.form-footer {
  display: flex;
  flex: none;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  border-top: 1px solid var(--border);
  padding-top: 12px;
}
.footer-spacer {
  flex: 1;
}
.remove-copy {
  flex: 1;
  margin: 0;
}
.danger-btn {
  color: var(--red);
}
@media (max-width: 580px) {
  .mcp-grid,
  .oauth-grid,
  .advanced-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
