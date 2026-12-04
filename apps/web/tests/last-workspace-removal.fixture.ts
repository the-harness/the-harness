import { UiSessionLauncherService } from "@harness/ui-session-launcher";
import { SessionsPanel } from "@harness/ui-explorer";
import { createRootScope } from "@harness/di";
import { RpcClientService } from "@harness/rpc";
import { UiSessionStatusService } from "@harness/session-status/ui";
import {
  StateSyncClientService,
  type StateSyncClient,
  type StateSyncContract,
  type StateSyncEndpoints,
} from "@harness/state-sync";
import { StreamClientService } from "@harness/stream";
import { extractScopedPath, Transport, type TransportPayload } from "@harness/transport";
import { UiAgentPresetService } from "@harness/agent-preset/ui";
import { UiModelSelectionService } from "@harness/model-selection/ui";
import { UiChatManagerService } from "@harness/ui-chat-manager";
import { provideScope } from "@harness/ui-di";
import {
  SessionsStateSyncContract,
  UiSessionsService,
} from "@harness/ui-sessions";
import { UiStorageService } from "@harness/ui-storage";
import { UiTabsService, UiWorkbenchService } from "@harness/ui-workbench";
import {
  UiWorkspaceService,
  WorkspaceStateSyncContract,
  type Workspace,
} from "@harness/ui-workspace";
import { createApp, h, shallowReactive } from "vue";
import { LocalSessionCatalog } from "./local-session-catalog.ts";
import "virtual:uno.css";
import "../src/style.css";

const localSessions = new LocalSessionCatalog();

class LocalTransport extends Transport {
  override async call(rawPath: string, body?: TransportPayload): Promise<TransportPayload | void> {
    const { path } = extractScopedPath([], rawPath);
    const parsed = typeof body === "string" ? JSON.parse(body) : body;
    if (localSessions.request(path, parsed)) return;
    switch (path) {
      case "/rpc/workspace.browseRoot":
        return JSON.stringify({ root: "/workspace" });
      case "/rpc/workspace.readDir":
        return JSON.stringify({ entries: [], truncated: false });
      case "/rpc/chat.listModels":
      case "/rpc/chat.listPresets":
        return JSON.stringify([]);
      case "/rpc/chat.acknowledgeStatus":
      case "/rpc/chat.abortRun":
        return undefined;
      default:
        throw new Error(`Unexpected request: ${path}`);
    }
  }

  override async *stream(): AsyncIterable<string> {}
}

class LocalCatalogs extends StateSyncClientService {
  private readonly workspaces = { items: shallowReactive<Workspace[]>([]), synced: true };

  override use<T extends StateSyncEndpoints>(contract: StateSyncContract<T>): StateSyncClient<T> {
    if (contract.namespace === SessionsStateSyncContract.namespace) {
      return { items: { items: localSessions.items, synced: true } } as unknown as StateSyncClient<T>;
    }
    if (contract.namespace === WorkspaceStateSyncContract.namespace) {
      return { items: this.workspaces } as unknown as StateSyncClient<T>;
    }
    return super.use(contract);
  }
}

const scope = createRootScope();
scope.provideAll([
  [Transport, LocalTransport],
  RpcClientService,
  StreamClientService,
  [StateSyncClientService, LocalCatalogs],
  UiStorageService,
  UiWorkspaceService,
  UiSessionsService,
  UiSessionStatusService,
  UiAgentPresetService,
  UiModelSelectionService,
  UiChatManagerService,
  UiSessionLauncherService,
  UiTabsService,
  UiWorkbenchService,
]);

export function mountConversations(): void {
  const workspace = scope.get(UiWorkspaceService).createWorkspace({
    name: "Only workspace",
    folders: ["/workspace"],
  });
  const sessions = scope.get(UiSessionsService);
  const id = "bound-conversation";
  const timestamp = Date.now();
  localSessions.items.push({
    id,
    workspaceId: workspace.id,
    title: "Bound conversation",
    createdAt: timestamp,
    updatedAt: timestamp,
  });
  sessions.activeId.value = id;

  const container = document.body.appendChild(document.createElement("div"));
  container.style.cssText = "width:320px;height:500px";
  createApp({
    setup() {
      provideScope(scope);
      return () => h(SessionsPanel);
    },
  }).mount(container);
}

export function readState() {
  const workspace = scope.get(UiWorkspaceService);
  const sessions = scope.get(UiSessionsService);
  return {
    activeWorkspace: workspace.activeWorkspaceId.value,
    activeSession: sessions.activeId.value,
    workspaceCount: workspace.workspaces.value.length,
    sessionCount: sessions.sessions.value.length,
  };
}
