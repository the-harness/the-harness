<script setup lang="ts">
import { nextTick, ref, shallowRef, useId } from "vue";
import { UiGatewayService } from "@harness/gateway/ui";
import { RpcClientService } from "@harness/rpc";
import { Button } from "@harness/ui-components-base";
import { useService } from "@harness/ui-di";
import { UiNotificationService } from "@harness/ui-notifications";
import { SshHarnessRpcContract, type SshConfigHost } from "../contract.ts";

const gateway = useService(UiGatewayService);
const sshRpc = useService(RpcClientService).use(SshHarnessRpcContract);
const notifications = useService(UiNotificationService);

const adding = ref(false);
const configHosts = shallowRef<readonly SshConfigHost[]>([]);
const name = ref("");
const generatedName = ref("");
const host = ref("");
const port = ref("");
const identityFile = ref("");
const remoteCommand = ref("");
const submitting = ref(false);
const hostInput = ref<HTMLInputElement>();
const portInput = ref<HTMLInputElement>();
const addTrigger = ref<HTMLElement>();
const portError = ref("");
const portErrorId = useId();
const configError = ref("");
const configLoading = ref(false);

async function openAddForm() {
  if (submitting.value) return;
  adding.value = true;
  await nextTick();
  hostInput.value?.focus();
  await loadConfigHosts();
}

async function loadConfigHosts(event?: MouseEvent) {
  if (configLoading.value) return;
  const trigger = event?.currentTarget;
  const restoreFocus = trigger === document.activeElement;
  configLoading.value = true;
  configError.value = "";
  try {
    configHosts.value = await sshRpc.listConfigHosts();
  } catch {
    configHosts.value = [];
    configError.value = "Unable to read ~/.ssh/config. Retry or enter a host below.";
  } finally {
    configLoading.value = false;
    await nextTick();
    if (restoreFocus && (document.activeElement === trigger || document.activeElement === document.body)) {
      hostInput.value?.focus();
    }
  }
}

async function cancelAddForm() {
  adding.value = false;
  resetForm();
  await nextTick();
  addTrigger.value?.querySelector("button")?.focus();
}

function applyConfigHost(entry: SshConfigHost) {
  if (!name.value.trim() || name.value === generatedName.value) name.value = entry.alias;
  generatedName.value = entry.alias;
  host.value = entry.alias;
  port.value = entry.port !== undefined ? String(entry.port) : "";
  portError.value = "";
  identityFile.value = entry.identityFile ?? "";
}

function resetForm() {
  name.value = "";
  generatedName.value = "";
  host.value = "";
  port.value = "";
  identityFile.value = "";
  remoteCommand.value = "";
  portError.value = "";
}

async function addSshHarness() {
  const trimmedHost = host.value.trim();
  const trimmedName = (name.value.trim() || trimmedHost).trim();
  if (!trimmedHost || !trimmedName || submitting.value) return;
  const parsedPort = port.value.trim() ? Number(port.value.trim()) : undefined;
  if (parsedPort !== undefined && (!Number.isInteger(parsedPort) || parsedPort <= 0 || parsedPort > 65535)) {
    portError.value = "Port must be an integer between 1 and 65535";
    portInput.value?.focus();
    return;
  }

  const previousFocus = document.activeElement;
  const restoreFocus = previousFocus instanceof HTMLElement && previousFocus.closest(".ssh-form");
  submitting.value = true;
  try {
    const { harnessId } = await sshRpc.add({
      name: trimmedName,
      host: trimmedHost,
      port: parsedPort,
      identityFile: identityFile.value.trim() || undefined,
      remoteCommand: remoteCommand.value.trim() || undefined,
    });
    resetForm();
    adding.value = false;
    await gateway.connect(harnessId);
  } catch (error) {
    notifications.error(error instanceof Error ? error.message : "Failed to add SSH harness");
  } finally {
    submitting.value = false;
    await nextTick();
    if (restoreFocus && (document.activeElement === previousFocus || document.activeElement === document.body)) {
      const target = adding.value ? previousFocus : addTrigger.value?.querySelector("button");
      if (target instanceof HTMLElement && target.isConnected) target.focus();
    }
  }
}
</script>

<template>
  <section class="ssh-harnesses">
    <div v-if="!adding" ref="addTrigger" class="ssh-add-trigger">
      <Button variant="primary" :disabled="submitting" @click="openAddForm">
        <span class="i-codicon-add" aria-hidden="true" />
        {{ submitting ? "Connecting…" : "Add SSH Harness" }}
      </Button>
    </div>

    <form v-else class="ssh-form" @submit.prevent="addSshHarness">
      <header class="ssh-form-header">
        <strong>Add SSH Harness</strong>
      </header>
      <div v-if="configError" class="ssh-config-error" role="alert">
        <span>{{ configError }}</span>
        <Button :disabled="configLoading" @click="loadConfigHosts">Retry loading SSH config</Button>
      </div>
      <p v-if="configLoading" class="ssh-config-loading" role="status">Loading SSH config…</p>
      <div v-if="configHosts.length > 0" class="ssh-config-hosts">
        <span class="ssh-config-label">From ~/.ssh/config</span>
        <div class="ssh-config-chips">
          <button
            v-for="entry in configHosts"
            :key="entry.alias"
            type="button"
            class="ssh-config-chip"
            :disabled="submitting"
            :title="[entry.user ? `${entry.user}@` : '', entry.hostName ?? entry.alias].join('')"
            @click="applyConfigHost(entry)"
          >
            {{ entry.alias }}
          </button>
        </div>
      </div>
      <div class="ssh-form-grid">
        <label class="ssh-field">
          <span>SSH Host</span>
          <input ref="hostInput" v-model="host" type="text" placeholder="user@devbox" :readonly="submitting" required />
        </label>
        <label class="ssh-field">
          <span>Display Name</span>
          <input v-model="name" type="text" placeholder="Optional (defaults to host)" :readonly="submitting" />
        </label>
        <label class="ssh-field">
          <span :id="`${portErrorId}-label`">Port</span>
          <input
            ref="portInput"
            v-model="port"
            :aria-labelledby="`${portErrorId}-label`"
            type="text"
            inputmode="numeric"
            placeholder="22 (optional)"
            :readonly="submitting"
            :aria-invalid="portError ? true : undefined"
            :aria-describedby="portError ? portErrorId : undefined"
            @input="portError = ''"
          />
          <span v-if="portError" :id="portErrorId" class="ssh-field-error" role="alert">{{ portError }}</span>
        </label>
        <label class="ssh-field">
          <span>Identity File</span>
          <input v-model="identityFile" type="text" placeholder="~/.ssh/id_ed25519 (optional)" :readonly="submitting" />
        </label>
        <label class="ssh-field ssh-field-wide">
          <span>Remote Command</span>
          <input v-model="remoteCommand" type="text" placeholder="Auto-boot (optional override)" :readonly="submitting" />
        </label>
      </div>
      <div class="ssh-form-actions">
        <Button type="button" :disabled="submitting" @click="cancelAddForm">
          Cancel
        </Button>
        <Button type="submit" variant="primary" :disabled="submitting || !host.trim()">
          {{ submitting ? "Connecting…" : "Add & Connect" }}
        </Button>
      </div>
    </form>
  </section>
</template>

<style scoped>
.ssh-harnesses {
  display: flex;
  flex-direction: column;
  padding: 2px 12px 10px;
  color: var(--fg);
}

.ssh-add-trigger {
  display: flex;
  justify-content: flex-start;
}

.ssh-form {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 12px;
  border: 1px solid var(--border);
  border-radius: 6px;
}

.ssh-form-header {
  font-size: 13px;
}

.ssh-config-error {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  font-size: 12px;
}

.ssh-config-loading {
  margin: 0;
  color: var(--muted);
  font-size: 12px;
}

.ssh-field .ssh-field-error {
  color: var(--error-fg);
  overflow-wrap: anywhere;
}

.ssh-field input[aria-invalid="true"] {
  border-color: var(--error-border);
}

.ssh-config-hosts {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.ssh-config-label {
  font-size: 11px;
  color: var(--muted);
}

.ssh-config-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.ssh-config-chip {
  padding: 2px 8px;
  border: 1px solid var(--border);
  border-radius: 999px;
  background: transparent;
  color: var(--fg);
  font-size: 11px;
  cursor: pointer;
}

.ssh-config-chip:hover {
  background: var(--menu-selection);
}

.ssh-form-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px 12px;
}

.ssh-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 12px;
}

.ssh-field > span {
  color: var(--muted);
  font-weight: 500;
}

.ssh-field input {
  height: 28px;
  padding: 0 8px;
  border: 1px solid var(--control-border);
  border-radius: 4px;
  background: var(--input);
  color: var(--fg);
  font-size: 12px;
}

.ssh-field-wide {
  grid-column: 1 / -1;
}

.ssh-form-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}
</style>
