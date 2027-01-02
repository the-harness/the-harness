import { defineSetup, inject } from "@harness/di";
import { RpcServerService } from "@harness/rpc";
import { StateSyncServerService } from "@harness/state-sync";
import { ToolCallService } from "@harness/tool-call";
import { effectScope, watch } from "reactivity";
import { watchMcpConfigFiles, type UseMcpConfigFilesOptions } from "./config.ts";
import { McpContract, McpStateSyncContract } from "./contract.ts";
import { McpService } from "./service.ts";

export const useMcp = defineSetup(() => {
  const mcp = inject(McpService);
  const toolCall = inject(ToolCallService);
  watch(
    () => mcp.toolDefinitions.value,
    (tools, _prev, onCleanup) => {
      const registrationScope = effectScope();
      onCleanup(() => registrationScope.stop());
      try {
        registrationScope.run(() => {
          for (const tool of tools) {
            toolCall.useTool(tool);
          }
        });
      } catch (error) {
        try {
          registrationScope.stop();
        } catch {}
        throw error;
      }
    },
    { immediate: true },
  );
});

export const useMcpConfigFiles = defineSetup((options: UseMcpConfigFilesOptions = {}) => {
  watchMcpConfigFiles(inject(McpService), options);
});

export const useMcpStateSyncHandlers = defineSetup(() => {
  const revision = inject(McpService).revisionHost;
  inject(StateSyncServerService).useHandlers(McpStateSyncContract, {
    revision: () => revision,
  });
});

export const useMcpRpcHandlers = defineSetup(() => {
  const mcp = inject(McpService);
  inject(RpcServerService).useHandlers(McpContract, {
    list: () => mcp.snapshots.value,
    save: (input) => mcp.saveServer(input),
    remove: ({ id, revision }) => mcp.removeServer(id, revision),
    setEnabled: ({ id, enabled }) => mcp.setEnabled(id, enabled),
    connect: ({ id }) => mcp.connectAndSnapshot(id),
    disconnect: ({ id }) => mcp.disconnectAndSnapshot(id),
    reconnect: ({ id }) => mcp.reconnectAndSnapshot(id),
    refreshTools: ({ id }) => mcp.refreshTools(id),
    test: (input) => mcp.testConnection(input),
    beginOAuth: ({ id }) => mcp.beginOAuth(id),
    cancelOAuth: ({ id }) => mcp.cancelOAuth(id),
    signOutOAuth: ({ id }) => mcp.signOutOAuth(id),
    listResources: ({ id }) => mcp.listResources(id),
    readResource: ({ id, uri }) => mcp.readResource(id, uri),
    listPrompts: ({ id }) => mcp.listPrompts(id),
    getPrompt: ({ id, name, args }) => mcp.getPrompt(id, name, args),
  });
});
