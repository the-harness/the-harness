import { brand } from "@harness/brand";
import { UiSessionLauncherService } from "@harness/ui-session-launcher";
import { SessionsPanel } from "@harness/ui-session-tree";
import { Scope } from "@harness/di";
import { OsFsPath } from "@harness/fs";
import type { HarnessId } from "@harness/harness-identity/types";
import { RpcClientService } from "@harness/rpc";
import { UiSessionStatusService } from "@harness/session-status/ui";
import {
  StateSyncClientService,
  type StateSyncClient,
  type StateSyncContract,
  type StateSyncEndpoints,
} from "@harness/state-sync";
import { StreamClientService } from "@harness/stream";
import { TransportClient, type TransportPayload } from "@harness/transport";
import { UiAgentPresetService } from "@harness/agent-preset/ui";
import { UiModelSelectionService } from "@harness/model-selection/ui";
import { UiChatManagerService } from "@harness/ui-chat-manager";
import { useCoreChatServices } from "@harness/ui-chat-workbench/workbench";
import { provideScope } from "@harness/ui-di";
import {
  sessionCreatedAtField,
  sessionUpdatedAtField,
  sessionWorkspaceIdField,
} from "@harness/session-digest/types";
import {
  SessionDigestStateSyncContract,
  UiSessionDigestService,
} from "@harness/session-digest/ui";
import {
  SessionsStateSyncContract,
  UiSessionManagerService,
  type SessionId,
} from "@harness/session-manager/ui";
import { sessionTitleField } from "@harness/session-title/types";
import { UiSessionTitleService } from "@harness/session-title/ui";
import { UiStorageService } from "@harness/ui-storage";
import { UiTabsService } from "@harness/ui-tabs";
import { workbenchServices } from "./workbench.fixture.ts";
import {
  UiWorkspaceManagerService,
  WorkspaceStateSyncContract,
  type Workspace,
} from "@harness/ui-workspace";
import { createApp, h, shallowReactive } from "vue";
import { LocalSessionCatalog } from "./local-session-catalog.ts";
import "virtual:uno.css";
import "../src/style.css";

const localSessions = new LocalSessionCatalog();

class LocalTransport extends TransportClient {
  override async call(rawPath: string, body?: TransportPayload): Promise<TransportPayload | void> {
    const path = rawPath;
    const parsed = typeof body === "string" ? JSON.parse(body) : body;
    if (localSessions.request(path, parsed)) return;
    switch (path) {
      case "rpc:workspaceBrowse.readDir":
        return JSON.stringify({ ok: true, value: { entries: [], truncated: false } });
      case "rpc:workspaceBrowse.setSessionRoots":
        return undefined;
      case "rpc:session-status.acknowledge":
        return undefined;
      case "rpc:chatControl.abort":
        return JSON.stringify(false);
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
    if (contract.namespace === SessionDigestStateSyncContract.namespace) {
      return { digests: { items: localSessions.digests, synced: true } } as unknown as StateSyncClient<T>;
    }
    if (contract.namespace === WorkspaceStateSyncContract.namespace) {
      return { items: this.workspaces } as unknown as StateSyncClient<T>;
    }
    return super.use(contract);
  }
}

const scope = Scope.createRoot();
scope.provideAll([
  [TransportClient, LocalTransport],
  RpcClientService,
  StreamClientService,
  [StateSyncClientService, LocalCatalogs],
  UiStorageService,
  UiWorkspaceManagerService,
  UiSessionManagerService,
  UiSessionDigestService,
  UiSessionTitleService,
  UiSessionStatusService,
  UiAgentPresetService,
  UiModelSelectionService,
  UiChatManagerService,
  UiSessionLauncherService,
  UiTabsService,
  ...workbenchServices,
]);
scope.setup(() => {
  useCoreChatServices();
});

export function mountConversations(): void {
  const workspace = scope.get(UiWorkspaceManagerService).createWorkspace({
    name: "Only workspace",
    folders: [
      OsFsPath.create({ harnessId: "local" as HarnessId, path: "/workspace" }),
    ],
  });
  const sessions = scope.get(UiSessionManagerService);
  const id = brand<SessionId>("bound-conversation");
  const timestamp = Date.now();
  localSessions.items.push({ id });
  localSessions.digests.set(id, {
    [sessionWorkspaceIdField.name]: workspace.id,
    [sessionTitleField.name]: "Bound conversation",
    [sessionCreatedAtField.name]: timestamp,
    [sessionUpdatedAtField.name]: timestamp,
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
  const workspace = scope.get(UiWorkspaceManagerService);
  const sessions = scope.get(UiSessionManagerService);
  return {
    activeWorkspace: workspace.activeWorkspaceId.value,
    activeSession: sessions.activeId.value,
    workspaceCount: workspace.workspaces.value.length,
    sessionCount: sessions.sessions.value.length,
  };
}
