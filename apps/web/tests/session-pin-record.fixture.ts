import { Scope } from "@harness/di";
import { OsFsPath } from "@harness/fs";
import type { HarnessId } from "@harness/harness-identity/types";
import { RpcClientService } from "@harness/rpc";
import { StateSyncClientService, SyncedRecordClient, type StateSyncClient, type StateSyncContract, type StateSyncEndpoints } from "@harness/state-sync";
import { TransportClient, type TransportCallOptions } from "@harness/transport";
import { sessionCreatedAtField, sessionWorkspaceIdField } from "@harness/session-digest/types";
import { sessionTitleField } from "@harness/session-title/types";
import { SessionDigestStateSyncContract, UiSessionDigestService } from "@harness/session-digest/ui";
import { SessionsStateSyncContract, UiSessionManagerService } from "@harness/session-manager/ui";
import { UiSessionTitleService } from "@harness/session-title/ui";
import { UiStorageService } from "@harness/ui-storage";
import { UiSessionStatusService } from "@harness/session-status/ui";
import { SessionPinStateSyncContract, UiSessionPinService } from "@harness/session-pin/ui";
import { UiSessionLauncherService } from "@harness/ui-session-launcher";
import { UiTabsService } from "@harness/ui-tabs";
import { UiPrimarySidebarService } from "@harness/ui-primary-sidebar";
import { UiWorkspaceManagerService } from "@harness/ui-workspace";
import { scopeKey } from "@harness/ui-di";
import { SessionsPanel } from "@harness/session-list/ui";
import { createApp, h, provide, ref, shallowReactive } from "vue";
import "../src/style.css";
import "virtual:uno.css";

const catalog = {
  synced: true,
  items: [{ id: "saved" }],
};
const digests = new SyncedRecordClient<Record<string, unknown>>();
digests.reset({ entries: { saved: {
  [sessionWorkspaceIdField.name]: "project",
  [sessionTitleField.name]: "Pinned conversation",
  [sessionCreatedAtField.name]: 1,
} } });
const pins = new SyncedRecordClient<number>();
pins.reset({ entries: { saved: 1 } });

class Transport extends TransportClient {
  override async call(path: string, options?: TransportCallOptions): Promise<void> {
    if (path !== "rpc:session-pin.unpin") throw new Error(`Unexpected request: ${path}`);
    const input = JSON.parse(options?.body as string) as { id: string };
    pins.receive({ type: "patch", delete: [input.id] });
  }
  override async *stream(): AsyncIterable<string> {}
}

class Catalog extends StateSyncClientService {
  override use<T extends StateSyncEndpoints>(contract: StateSyncContract<T>): StateSyncClient<T> {
    if (contract.namespace === SessionDigestStateSyncContract.namespace) return { digests } as unknown as StateSyncClient<T>;
    if (contract.namespace === SessionPinStateSyncContract.namespace) return { pinned: pins } as unknown as StateSyncClient<T>;
    if (contract.namespace === SessionsStateSyncContract.namespace) return { items: catalog } as unknown as StateSyncClient<T>;
    throw new Error(`Unexpected catalog: ${contract.namespace}`);
  }
}

const scope = Scope.createRoot();
scope.provideAll([[TransportClient, Transport], RpcClientService, [StateSyncClientService, Catalog], UiStorageService, UiSessionManagerService, UiSessionDigestService, UiSessionTitleService, UiSessionPinService]);
await scope.ready();
const workspace = {
  id: "project",
  name: "Harness project",
  executors: [{ folders: [OsFsPath.create({ harnessId: "local" as HarnessId, path: "/project" })] }],
};
const primaryTab = shallowReactive<{ descriptor?: { sessionId?: string; workspaceId?: string } }>({});
const sessions = scope.get(UiSessionManagerService);
sessions.hooks.open.use((id) => {
  sessions.activeId.value = id;
  primaryTab.descriptor = { sessionId: id };
  return true;
});
const services = new Map<unknown, unknown>([
  [UiSessionManagerService, sessions],
  [UiSessionDigestService, scope.get(UiSessionDigestService)],
  [UiSessionTitleService, scope.get(UiSessionTitleService)],
  [UiSessionPinService, scope.get(UiSessionPinService)],
  [UiSessionStatusService, { present: () => ({ icon: "i-codicon-chat-sparkle" }) }],
  [UiSessionLauncherService, { focusComposer: () => {} }],
  [UiPrimarySidebarService, { panels: () => [] }],
  [UiTabsService, { get: (id: string) => (id === "primary" ? primaryTab : undefined) }],
  [UiWorkspaceManagerService, {
    workspaces: ref([workspace]), synced: ref(true), activeWorkspaceId: ref("project"), currentWorkspace: ref(workspace),
    getRemoteInfo: () => undefined, getWorkspace: (id: string) => id === workspace.id ? workspace : undefined,
    open: (id: string) => { primaryTab.descriptor = { workspaceId: id }; return true; },
  }],
]);

createApp({
  setup() {
    provide(scopeKey, { get: (id: unknown) => services.get(id), getOptional: (id: unknown) => services.get(id) } as Scope);
    return () => h("main", { style: "display:flex;height:500px;padding:24px;gap:24px" }, [
      h("aside", { style: "width:320px;display:flex;flex-direction:column;border:1px solid var(--border)" }, [
        h("h2", { style: "padding:12px;font-size:13px" }, "Conversations"), h(SessionsPanel),
      ]),
      h("section", { style: "padding:24px;flex:1;background:var(--surface)" }, [
        h("h1", { style: "font-size:20px" }, "Harness"),
        h("p", { style: "margin-top:16px" }, "Choose a workspace to continue your conversation."),
      ]),
    ]);
  },
}).mount("#app");
