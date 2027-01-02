import { Scope } from "@harness/di";
import { OsFsPath } from "@harness/fs";
import type { HarnessId } from "@harness/harness-identity/types";
import { RpcClientService } from "@harness/rpc";
import type { SessionId } from "@harness/session-manager/types";
import type { WorkspaceId } from "@harness/workspace-catalog/types";
import { StateSyncClientService, type StateSyncClient, type StateSyncContract, type StateSyncEndpoints } from "@harness/state-sync";
import { TransportClient, type TransportCallOptions } from "@harness/transport";
import { SessionDigestStateSyncContract, UiSessionDigestService } from "@harness/session-digest/ui";
import { SessionsStateSyncContract, UiSessionManagerService } from "@harness/session-manager/ui";
import { UiSessionTitleService } from "@harness/session-title/ui";
import { SessionStatusStateSyncContract, UiSessionStatusService } from "@harness/session-status/ui";
import { UiSessionLauncherService } from "@harness/ui-session-launcher";
import { UiTabsService } from "@harness/ui-tabs";
import { UiWorkspaceManagerService } from "@harness/ui-workspace";
import { scopeKey } from "@harness/ui-di";
import {
  SessionListRpcContract,
  SessionListStateSyncContract,
  SessionsPanel,
  UiSessionListService,
  type SessionListItem,
} from "@harness/session-list/ui";
import { createApp, h, provide, ref, shallowReactive } from "vue";
import "../src/style.css";
import "virtual:uno.css";

const items: SessionListItem[] = [
  {
    id: "session-active" as SessionId,
    workspaceId: "project" as WorkspaceId,
    title: "Active session",
    updatedAt: 30,
    hasChildren: false,
    status: {
      icon: "i-codicon-comment",
      color: "var(--accent)",
      pulse: true,
      tooltip: "Working",
    },
  },
  {
    id: "session-idle-parent" as SessionId,
    workspaceId: "project" as WorkspaceId,
    title: "Idle parent session",
    updatedAt: 20,
    hasChildren: true,
  },
  {
    id: "session-idle-leaf" as SessionId,
    workspaceId: "project" as WorkspaceId,
    title: "Idle leaf session",
    updatedAt: 10,
    hasChildren: false,
  },
];

class LocalTransport extends TransportClient {
  override async call(path: string, { body }: TransportCallOptions = {}): Promise<unknown> {
    if (path === SessionListRpcContract.endpoints.listBucket.route) {
      const input = JSON.parse(body as string) as { bucket: { type: string } };
      if (input.bucket.type === "workspace") {
        return { items, hasMore: false, remainingCount: 0 };
      }
      return { items: [], hasMore: false, remainingCount: 0 };
    }
    throw new Error(`Unexpected request: ${path}`);
  }
  override async *stream(): AsyncIterable<string> {}
}

class LocalStateSync extends StateSyncClientService {
  override use<T extends StateSyncEndpoints>(contract: StateSyncContract<T>): StateSyncClient<T> {
    if (contract.namespace === SessionsStateSyncContract.namespace) {
      return { items: { synced: true, items: [] } } as unknown as StateSyncClient<T>;
    }
    if (contract.namespace === SessionDigestStateSyncContract.namespace) {
      return { digests: { synced: true, items: new Map() } } as unknown as StateSyncClient<T>;
    }
    if (contract.namespace === SessionStatusStateSyncContract.namespace) {
      return { active: { synced: true, items: new Map() } } as unknown as StateSyncClient<T>;
    }
    if (contract.namespace === SessionListStateSyncContract.namespace) {
      return {
        hotItems: { synced: true, items },
        removedIds: { synced: true, items: [] },
      } as unknown as StateSyncClient<T>;
    }
    throw new Error(`Unexpected contract: ${contract.namespace}`);
  }
}

const scope = Scope.createRoot();
scope.provideAll([
  [TransportClient, LocalTransport],
  RpcClientService,
  [StateSyncClientService, LocalStateSync],
  UiSessionManagerService,
  UiSessionDigestService,
  UiSessionTitleService,
  UiSessionStatusService,
  UiSessionListService,
]);
await scope.ready();

const workspace = shallowReactive({
  id: "project",
  name: "Harness project",
  executors: [{ folders: [OsFsPath.create({ harnessId: "local" as HarnessId, path: "/project" })] }],
});

const services = new Map<unknown, unknown>([
  [UiSessionManagerService, scope.get(UiSessionManagerService)],
  [UiSessionDigestService, scope.get(UiSessionDigestService)],
  [UiSessionTitleService, scope.get(UiSessionTitleService)],
  [UiSessionStatusService, scope.get(UiSessionStatusService)],
  [UiSessionListService, scope.get(UiSessionListService)],
  [UiSessionLauncherService, { focusComposer: () => {} }],
  [UiTabsService, { get: () => undefined }],
  [UiWorkspaceManagerService, {
    workspaces: ref([workspace]),
    synced: ref(true),
    activeWorkspaceId: ref("project"),
    currentWorkspace: ref(workspace),
    getRemoteInfo: () => undefined,
    getWorkspace: (id: string) => (id === workspace.id ? workspace : undefined),
  }],
]);

createApp({
  setup() {
    const get = (id: unknown) => services.get(id);
    provide(scopeKey, { get, getOptional: get } as Scope);
    return () =>
      h("main", { style: "display:flex; height:340px; padding:24px" }, [
        h("aside", { style: "width:300px; display:flex; flex-direction:column; border:1px solid var(--panel-border)" }, [
          h(SessionsPanel),
        ]),
      ]);
  },
}).mount("#app");
