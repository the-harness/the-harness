import { watchEffect } from "vue";
import { inject, useServices } from "@harness/di";
import { UiCommandsService } from "@harness/ui-commands";
import { UiSettingsService } from "@harness/ui-settings";
import { UiStatusBarService } from "@harness/ui-status-bar";
import McpSettingRow from "./components/McpSettingRow.vue";
import McpSettingsPanel from "./components/McpSettingsPanel.vue";
import { UiMcpService } from "./service.ts";

export function useMcpWorkbench(): void {
  useServices([UiMcpService]);
  const mcp = inject(UiMcpService);
  const settings = inject(UiSettingsService);
  const commands = inject(UiCommandsService);
  const statusBar = inject(UiStatusBarService);

  settings.use(
    {
      id: "conversations",
      label: "Conversations",
      scope: "harness",
      component: McpSettingRow,
    },
    { before: settings.anchors.layout },
  );

  settings.use({
    id: "mcp",
    label: "MCP Servers",
    display: "full",
    search: "section",
    scope: "harness",
    component: McpSettingsPanel,
  });

  commands.useCommand("manage-mcp-servers", () => settings.open("mcp"), {
    title: "MCP: Manage Servers",
    icon: "i-codicon-plug",
  });
  commands.useCommand("refresh-mcp-servers", () => void mcp.refresh(), {
    title: "MCP: Refresh Servers",
    icon: "i-codicon-refresh",
  });

  const statusItem = statusBar.useItem({
    id: "harness.mcp.status",
    alignment: "right",
    priority: 50,
  });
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
}
