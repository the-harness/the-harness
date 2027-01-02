<script setup lang="ts">
import { computed } from "vue";
import { Button } from "@harness/ui-components-base";
import { useService } from "@harness/ui-di";
import { UiSettingsService } from "@harness/ui-settings";
import { UiMcpService } from "../service.ts";

const settings = useService(UiSettingsService);
const mcp = useService(UiMcpService);

const summary = computed(() => {
  const total = mcp.servers.value.length;
  if (total === 0) return "No MCP servers configured.";
  const connected = mcp.connectedCount.value;
  const authNeeded = mcp.needsAuthCount.value;
  const base = `${connected} of ${total} ${total === 1 ? "server" : "servers"} connected`;
  return authNeeded > 0 ? `${base} · ${authNeeded} needs sign-in` : base;
});
</script>

<template>
  <div class="setting">
    <strong>MCP Servers</strong>
    <span>{{ summary }}</span>
    <Button @click="settings.open('mcp')">Manage MCP Servers</Button>
  </div>
</template>
