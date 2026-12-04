import { inject } from "@harness/di";
import { RpcServerService } from "@harness/rpc";
import { StateSyncServerService, SyncedValueHost } from "@harness/state-sync";
import { computed } from "reactivity";
import { McpContract, McpStateSyncContract } from "./contract.ts";
import { McpService } from "./service.ts";

export function useMcpHandlers(): void {
  const mcp = inject(McpService);
  const revision = new SyncedValueHost(
    computed(() =>
      mcp.snapshots.value
        .map(
          (s) =>
            `${s.id}:${s.revision ?? ""}:${s.status}:${s.enabled}:${s.authStatus ?? ""}:${s.tools.length}:${s.resourcesCount}:${s.promptsCount}:${s.error ?? ""}`,
        )
        .join("|"),
    ),
  );

  inject(StateSyncServerService).useHandlers(McpStateSyncContract, {
    revision: () => revision,
  });

  const requireSnapshot = (id: string) => {
    const snap = mcp.getSnapshot(id);
    if (!snap) throw new Error(`MCP server not found: ${id}`);
    return snap;
  };

  inject(RpcServerService).useHandlers(McpContract, {
    list: () => mcp.snapshots.value,
    save: (input) => mcp.saveServer(input),
    remove: ({ id, revision }) => mcp.removeServer(id, revision),
    setEnabled: ({ id, enabled }) => mcp.setEnabled(id, enabled),
    connect: async ({ id }) => {
      await mcp.connect(id).catch(() => {});
      return requireSnapshot(id);
    },
    disconnect: async ({ id }) => {
      await mcp.disconnect(id);
      return requireSnapshot(id);
    },
    reconnect: async ({ id }) => {
      await mcp.reconnect(id).catch(() => {});
      return requireSnapshot(id);
    },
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
}
