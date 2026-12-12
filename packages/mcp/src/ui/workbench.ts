import { watchEffect } from "vue";
import { defineSetup, inject } from "@harness/di";
import { UiCommandsService } from "@harness/ui-commands";
import { UiSettingsService } from "@harness/ui-settings";
import { UiStatusBarService } from "@harness/ui-status-bar";
import McpSettingRow from "./components/McpSettingRow.vue";
import McpSettingsPanel from "./components/McpSettingsPanel.vue";
import { UiMcpService } from "./service.ts";

export const useMcpConversationsSetting = defineSetup(() => {
  inject(UiSettingsService).use({
    id: "conversations",
    label: "Conversations",
    scope: "harness",
    component: McpSettingRow,
  });
});

export const useMcpSettingsPanel = defineSetup(() => {
  inject(UiSettingsService).use({
    id: "mcp",
    label: "MCP Servers",
    display: "full",
    search: "section",
    scope: "harness",
    component: McpSettingsPanel,
  });
});

export const useManageMcpServersCommand = defineSetup(() => {
  const settings = inject(UiSettingsService);
  inject(UiCommandsService).useCommand("manage-mcp-servers", () => settings.open("mcp"), {
    title: "MCP: Manage Servers",
    icon: "i-codicon-plug",
  });
});

export const useRefreshMcpServersCommand = defineSetup(() => {
  const mcp = inject(UiMcpService);
  inject(UiCommandsService).useCommand("refresh-mcp-servers", () => void mcp.refresh(), {
    title: "MCP: Refresh Servers",
    icon: "i-codicon-refresh",
  });
});

export const useMcpStatusBarItem = defineSetup(() => {
  const statusItem = inject(UiStatusBarService).useItem({
    id: "harness.mcp.status",
    alignment: "right",
    priority: 50,
  });
  const mcp = inject(UiMcpService);
  statusItem.name = "MCP Servers";
  statusItem.command = "manage-mcp-servers";

  watchEffect(() => {
    const total = mcp.servers.value.length;
    const connected = mcp.connectedCount.value;
    const authNeeded = mcp.needsAuthCount.value;
    statusItem.visible = total > 0;
    if (authNeeded > 0) {
      statusItem.text = `$(warning) MCP: ${authNeeded} auth`;
      statusItem.background = "warning";
      statusItem.tooltip = `${authNeeded} MCP server(s) require sign-in`;
    } else {
      statusItem.text = `$(plug) MCP: ${connected}/${total}`;
      statusItem.background = undefined;
      statusItem.tooltip = `${connected} of ${total} MCP servers connected`;
    }
  });
});
