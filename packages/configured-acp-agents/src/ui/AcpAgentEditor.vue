<!-- UI reference skill: vscode-ui; revision: 4378eb0b965339a354d357fcb5ae33d2e10bf20e; components: SettingsEditor, InputBox, SelectBox, Button. Adaptation: Form editor for configuring an ACP agent preset aligned with ProviderEditor. -->
<script setup lang="ts">
import { computed, ref, watch } from "vue";
import type { AcpAgentSummary, AcpPermissionMode, AcpQuota, SaveAcpAgent } from "../contract.ts";
import { Button, IconButton, Notice, SelectBox, type SelectOption } from "@harness/ui-components-base";

const props = defineProps<{
  agent?: AcpAgentSummary;
  saving?: boolean;
  canReset?: boolean;
  quota?: AcpQuota;
  quotaLoading?: boolean;
  error?: string;
}>();

const emit = defineEmits<{
  save: [payload: SaveAcpAgent];
  reset: [];
  remove: [];
  checkQuota: [];
  cancel: [];
}>();

const permissionOptions: readonly SelectOption[] = [
  { value: "ask", label: "Ask before running tools" },
  { value: "auto", label: "Auto-approve tool requests" },
];

const isEdit = computed(() => props.agent !== undefined);
const supportsQuota = computed(
  () =>
    props.agent !== undefined &&
    (props.agent.id === "antigravity" || props.agent.command.split(/[\\/]/).pop() === "agy"),
);

watch(
  supportsQuota,
  (supported) => {
    if (supported && props.quota === undefined && !props.quotaLoading) {
      emit("checkQuota");
    }
  },
  { immediate: true },
);
const id = ref("");
const name = ref("");
const description = ref("");
const command = ref("");
const argsText = ref("");
const envText = ref("");
const permissionMode = ref<AcpPermissionMode>("ask");
const confirmRemove = ref(false);
const localError = ref("");

watch(
  () => props.agent,
  (agent) => {
    id.value = agent?.id ?? "";
    name.value = agent?.name ?? "";
    description.value = agent?.description ?? "";
    command.value = agent?.command ?? "";
    argsText.value = agent?.args.join("\n") ?? "";
    envText.value = agent?.env
      ? Object.entries(agent.env)
          .map(([k, v]) => `${k}=${v}`)
          .join("\n")
      : "";
    permissionMode.value = agent?.permissionMode ?? "ask";
    confirmRemove.value = false;
    localError.value = "";
  },
  { immediate: true },
);

function parseEnv(raw: string): Readonly<Record<string, string>> | undefined {
  const out: Record<string, string> = {};
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) {
      throw new Error(`Invalid environment variable "${trimmed}" (expected KEY=VALUE).`);
    }
    out[trimmed.slice(0, eq).trim()] = trimmed.slice(eq + 1);
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function submit() {
  localError.value = "";
  const trimmedId = id.value.trim();
  const trimmedName = name.value.trim();
  const trimmedCommand = command.value.trim();
  if (!trimmedId || !trimmedName || !trimmedCommand) {
    localError.value = "Identifier, Name, and Command are required.";
    return;
  }
  let env: Readonly<Record<string, string>> | undefined;
  try {
    env = parseEnv(envText.value);
  } catch (err) {
    localError.value = err instanceof Error ? err.message : String(err);
    return;
  }
  const args = argsText.value
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  emit("save", {
    id: trimmedId,
    name: trimmedName,
    description: description.value.trim() || undefined,
    command: trimmedCommand,
    args,
    env,
    permissionMode: permissionMode.value,
    revision: props.agent?.revision,
  });
}
</script>

<template>
  <form class="acp-form" novalidate @submit.prevent="submit">
    <Notice v-if="localError || error" severity="error" variant="banner">
      {{ localError || error }}
    </Notice>

    <fieldset class="acp-grid" :disabled="saving" aria-label="ACP agent configuration">
      <label>
        <span>Identifier</span>
        <input
          v-model="id"
          type="text"
          placeholder="my-acp-agent"
          :disabled="isEdit"
          autocomplete="off"
          spellcheck="false"
          required
        />
      </label>

      <label>
        <span>Name</span>
        <input
          v-model="name"
          type="text"
          placeholder="My ACP Agent"
          autocomplete="off"
          required
        />
      </label>

      <label class="field-wide">
        <span>Command</span>
        <input
          v-model="command"
          class="mono"
          type="text"
          placeholder="e.g. agy, kimi, gemini"
          autocomplete="off"
          spellcheck="false"
          required
        />
      </label>

      <label class="field-wide">
        <span>Permission mode</span>
        <SelectBox
          v-model="permissionMode"
          :options="permissionOptions"
          aria-label="Permission mode"
        />
      </label>

      <label class="field-wide">
        <span>Description</span>
        <input
          v-model="description"
          type="text"
          placeholder="External coding agent over ACP (optional)"
        />
      </label>

      <details class="acp-advanced field-wide" :open="Boolean(argsText || envText)">
        <summary>Arguments &amp; environment variables</summary>
        <div class="acp-advanced-fields">
          <label>
            <span>Arguments <span class="hint">One per line</span></span>
            <textarea
              v-model="argsText"
              class="mono"
              rows="3"
              placeholder="acp"
              spellcheck="false"
            />
          </label>

          <label>
            <span>Environment variables <span class="hint">KEY=VALUE, one per line</span></span>
            <textarea
              v-model="envText"
              class="mono"
              rows="3"
              placeholder="GEMINI_API_KEY=..."
              spellcheck="false"
            />
          </label>
        </div>
      </details>
    </fieldset>

    <section v-if="supportsQuota" class="acp-quota-box" aria-label="Usage quota">
      <div class="acp-quota-header">
        <span>Usage quota</span>
        <IconButton
          icon="i-codicon-refresh"
          :class="{ 'animate-spin': quotaLoading }"
          label="Refresh quota"
          :disabled="quotaLoading || saving"
          @click="emit('checkQuota')"
        />
      </div>
      <p v-if="quotaLoading && !quota" role="status" class="acp-quota-loading">Loading quota…</p>
      <div v-else-if="quota" class="acp-quota-groups">
        <div v-for="group in quota.groups" :key="group.name" class="acp-quota-group">
          <strong>{{ group.name }}</strong>
          <div class="acp-quota-buckets">
            <span v-for="bucket in group.buckets" :key="bucket.id" class="acp-quota-bucket">
              {{ bucket.window }}: {{ bucket.remainingPercent ?? "?" }}%
            </span>
          </div>
        </div>
      </div>
    </section>

    <footer class="acp-footer">
      <template v-if="confirmRemove">
        <p role="status" class="acp-remove-copy">
          Remove {{ agent?.name || agent?.id }}?
        </p>
        <Button type="button" :disabled="saving" @click="confirmRemove = false">Keep</Button>
        <Button type="button" class="acp-delete" :disabled="saving" @click="emit('remove')">
          Confirm Remove
        </Button>
      </template>
      <template v-else>
        <Button
          v-if="isEdit && canReset"
          type="button"
          variant="text"
          :disabled="saving"
          @click="emit('reset')"
        >
          Reset Setting
        </Button>
        <Button
          v-else-if="isEdit"
          type="button"
          class="acp-delete"
          variant="text"
          :disabled="saving"
          @click="confirmRemove = true"
        >
          Remove Agent
        </Button>
        <span class="acp-footer-spacer" />
        <Button type="button" :disabled="saving" @click="emit('cancel')">Cancel</Button>
        <Button type="submit" variant="primary" :disabled="saving">
          {{ saving ? "Saving…" : isEdit ? "Save Changes" : "Add Agent" }}
        </Button>
      </template>
    </footer>
  </form>
</template>

<style scoped>
.acp-form {
  display: flex;
  flex-direction: column;
  gap: 14px;
  max-width: 560px;
}

.acp-grid {
  display: grid;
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

.acp-grid label {
  display: grid;
  gap: 5px;
  align-content: start;
  min-width: 0;
}

.acp-grid label > span:first-child {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  font-size: 13px;
  font-weight: 500;
  color: var(--fg);
}

.hint {
  font-size: 12px;
  font-weight: 400;
  color: var(--muted);
}

.acp-grid input,
.acp-grid textarea {
  width: 100%;
  min-width: 0;
  padding: 4px 8px;
  border: 1px solid var(--control-border);
  border-radius: 3px;
  background: var(--input);
  color: var(--fg);
  font: inherit;
  font-size: 13px;
}

.acp-grid input {
  min-height: 28px;
}

.acp-grid textarea {
  resize: vertical;
}

.mono {
  font-family: var(--font-mono, monospace);
}

.acp-grid input:focus-visible,
.acp-grid textarea:focus-visible {
  outline: 1px solid var(--focus);
  outline-offset: -1px;
}

.acp-grid input:disabled,
.acp-grid textarea:disabled {
  color: var(--muted);
}

.acp-advanced {
  border: 1px solid var(--border);
  border-radius: 4px;
  padding: 6px 10px;
  background: var(--surface);
}

.acp-advanced summary {
  cursor: pointer;
  color: var(--muted);
  font-size: 12px;
  font-weight: 500;
  user-select: none;
}

.acp-advanced[open] summary {
  margin-bottom: 10px;
  color: var(--fg);
}

.acp-advanced-fields {
  display: grid;
  gap: 12px;
}

.acp-quota-box {
  display: grid;
  gap: 8px;
  border: 1px solid var(--border);
  border-radius: 4px;
  padding: 8px 10px;
  background: var(--surface);
}

.acp-quota-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 12px;
  font-weight: 500;
  color: var(--fg);
}

.acp-quota-groups {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto auto;
  gap: 6px 14px;
  align-items: baseline;
}

.acp-quota-group {
  display: contents;
  font-size: 12px;
}

.acp-quota-group strong {
  color: var(--strong);
  font-weight: 500;
  white-space: nowrap;
}

.acp-quota-buckets {
  display: contents;
}

.acp-quota-bucket {
  color: var(--muted);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  text-align: right;
  white-space: nowrap;
}

.acp-quota-loading {
  margin: 0;
  font-size: 12px;
  color: var(--muted);
}

.acp-footer {
  display: flex;
  flex: none;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  border-top: 1px solid var(--border);
  padding-top: 12px;
}

.acp-footer-spacer {
  flex: 1;
}

.acp-remove-copy {
  flex: 1;
  margin: 0;
}

.acp-delete {
  color: var(--red);
}
</style>
