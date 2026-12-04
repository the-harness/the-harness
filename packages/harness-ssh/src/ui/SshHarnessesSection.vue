<script setup lang="ts">
import { ref, shallowRef } from "vue";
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
const host = ref("");
const port = ref("");
const identityFile = ref("");
const remoteCommand = ref("");
const submitting = ref(false);

async function openAddForm() {
  adding.value = true;
  try {
    configHosts.value = await sshRpc.listConfigHosts();
  } catch {
    configHosts.value = [];
  }
}

function applyConfigHost(entry: SshConfigHost) {
  host.value = entry.alias;
  if (!name.value.trim()) name.value = entry.alias;
  port.value = entry.port !== undefined ? String(entry.port) : "";
  identityFile.value = entry.identityFile ?? "";
}

function resetForm() {
  name.value = "";
  host.value = "";
  port.value = "";
  identityFile.value = "";
  remoteCommand.value = "";
}

async function addSshHarness() {
  const trimmedHost = host.value.trim();
  const trimmedName = (name.value.trim() || trimmedHost).trim();
  if (!trimmedHost || !trimmedName || submitting.value) return;
  const parsedPort = port.value.trim() ? Number(port.value.trim()) : undefined;
  if (parsedPort !== undefined && (!Number.isInteger(parsedPort) || parsedPort <= 0)) {
    notifications.error("Port must be a positive integer");
    return;
  }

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
  }
}
</script>

<template>
  <section class="ssh-harnesses">
    <div v-if="!adding" class="ssh-add-trigger">
      <Button variant="primary" @click="openAddForm">
        <span class="i-codicon-add" aria-hidden="true" />
        Add SSH Harness
      </Button>
    </div>

    <form v-else class="ssh-form" @submit.prevent="addSshHarness">
      <header class="ssh-form-header">
        <strong>Add SSH Harness</strong>
      </header>
      <div v-if="configHosts.length > 0" class="ssh-config-hosts">
        <span class="ssh-config-label">From ~/.ssh/config</span>
        <div class="ssh-config-chips">
          <button
            v-for="entry in configHosts"
            :key="entry.alias"
            type="button"
            class="ssh-config-chip"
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
          <input v-model="host" type="text" placeholder="user@devbox" required />
        </label>
        <label class="ssh-field">
          <span>Display Name</span>
          <input v-model="name" type="text" placeholder="Optional (defaults to host)" />
        </label>
        <label class="ssh-field">
          <span>Port</span>
          <input v-model="port" type="text" placeholder="22 (optional)" />
        </label>
        <label class="ssh-field">
          <span>Identity File</span>
          <input v-model="identityFile" type="text" placeholder="~/.ssh/id_ed25519 (optional)" />
        </label>
        <label class="ssh-field ssh-field-wide">
          <span>Remote Command</span>
          <input v-model="remoteCommand" type="text" placeholder="Auto-boot (optional override)" />
        </label>
      </div>
      <div class="ssh-form-actions">
        <Button type="button" :disabled="submitting" @click="adding = false; resetForm()">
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
