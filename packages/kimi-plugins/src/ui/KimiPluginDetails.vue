<script setup lang="ts">
import { UiExtensionClient, UiExtensionsService } from "@harness/extensions/ui";
import { computed, reactive } from "vue";
import type { ExtensionInfo } from "@harness/extensions/types";
import { Button } from "@harness/ui-components-base";
import { useService } from "@harness/ui-di";
import { UiNotificationService } from "@harness/ui-notifications";
import { KimiPluginSource, KimiPluginsRpc, KimiPluginsStateSync } from "../types.ts";

const props = defineProps<{ readonly extension: ExtensionInfo }>();
const plugins = useService(UiExtensionsService);
const notifications = useService(UiNotificationService);
const pluginClient = useService(UiExtensionClient);
const rpc = pluginClient.rpc.use(KimiPluginsRpc);
const { summaries } = pluginClient.stateSync.use(KimiPluginsStateSync);
const pendingServers = reactive(new Set<string>());

const kimiId = computed(() =>
  props.extension.id.startsWith("kimi:") ? props.extension.id.slice("kimi:".length) : props.extension.id,
);

const summary = computed(() => {
  if (!(props.extension.source instanceof KimiPluginSource)) return undefined;
  return summaries.value?.[kimiId.value];
});

async function toggleMcp(serverName: string, enabled: boolean): Promise<void> {
  if (pendingServers.has(serverName)) return;
  pendingServers.add(serverName);
  const next = !enabled;
  try {
    await plugins.perform(async () => {
      await rpc.setMcpEnabled({ pluginId: kimiId.value, serverName, enabled: next });
      notifications.success(`${next ? "Enabled" : "Disabled"} MCP server ${serverName}`);
    });
  } finally {
    pendingServers.delete(serverName);
  }
}
</script>

<template>
  <section v-if="summary" class="kimi-plugin-details">
    <h3>Kimi Plugin Capabilities</h3>
    <dl>
      <dt>Commands</dt>
      <dd>{{ summary.commandNames.length ? summary.commandNames.map((n) => `/${summary.id}:${n}`).join(", ") : "None" }}</dd>
      <dt>Agents</dt>
      <dd>
        <span>{{ summary.agentNames.length ? summary.agentNames.join(", ") : "None" }}</span>
        <p v-if="summary.agentNames.length" class="kimi-plugin-unsupported" role="alert">
          Plugin agents are not supported outside Kimi Agent.
        </p>
      </dd>
      <dt>External Hooks</dt>
      <dd>{{ summary.hooksCount }}</dd>
      <dt>System Prompt</dt>
      <dd>{{ summary.hasSystemPrompt ? "Included" : "None" }}</dd>
      <dt>Session Start Skill</dt>
      <dd>{{ summary.sessionStartSkill ?? "None" }}</dd>
    </dl>

    <div v-if="summary.mcpServers.length" class="kimi-plugin-mcp">
      <h4>MCP Servers</h4>
      <ul>
        <li v-for="server in summary.mcpServers" :key="server.name" class="kimi-mcp-row">
          <span>
            <code>plugin-{{ summary.id }}:{{ server.name }}</code>
            <small> ({{ server.transport }})</small>
          </span>
          <Button :disabled="pendingServers.has(server.name)" @click="toggleMcp(server.name, server.enabled)">
            {{ server.enabled ? "Disable" : "Enable" }}
          </Button>
        </li>
      </ul>
    </div>
  </section>
</template>

<style scoped>
.kimi-plugin-details {
  padding-top: 17px;
  margin-top: 17px;
  border-top: 1px solid var(--border);
}
.kimi-plugin-details h3,
.kimi-plugin-mcp h4 {
  margin: 0 0 10px;
  color: var(--strong);
  font-size: 13px;
  font-weight: 600;
}
.kimi-plugin-details dl {
  display: grid;
  grid-template-columns: max-content minmax(0, 1fr);
  gap: 7px 18px;
  margin: 0;
}
.kimi-plugin-details dt {
  color: var(--muted);
}
.kimi-plugin-details dd {
  margin: 0;
  overflow-wrap: anywhere;
  user-select: text;
  -webkit-user-select: text;
}
.kimi-plugin-unsupported {
  margin: 4px 0 0;
  color: var(--red);
  font-size: 12px;
}
.kimi-plugin-mcp {
  margin-top: 16px;
}
.kimi-plugin-mcp ul {
  list-style: none;
  padding: 0;
  margin: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.kimi-mcp-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
.kimi-mcp-row > span {
  flex: 1 1 160px;
  min-width: 0;
  overflow-wrap: anywhere;
  user-select: text;
  -webkit-user-select: text;
}
.kimi-mcp-row > button {
  flex: none;
}
</style>
