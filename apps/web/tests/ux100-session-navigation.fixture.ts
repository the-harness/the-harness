import { Scope } from "@harness/di";
import { OsFsPath } from "@harness/fs";
import type { HarnessId } from "@harness/harness-identity/types";
import { RpcClientService } from "@harness/rpc";
import { StateSyncClientService, type StateSyncClient, type StateSyncContract, type StateSyncEndpoints } from "@harness/state-sync";
import { TransportClient, type TransportCallOptions } from "@harness/transport";
import { sessionUpdatedAtField } from "@harness/session-digest/types";
import { sessionCreatedAtField, sessionWorkspaceIdField } from "@harness/session-digest/types";
import { sessionTitleField } from "@harness/session-title/types";
import { SessionDigestStateSyncContract, UiSessionDigestService } from "@harness/session-digest/ui";
import { SessionsStateSyncContract, UiSessionManagerService, type SessionInfo } from "@harness/session-manager/ui";
import { UiSessionTitleService } from "@harness/session-title/ui";
import { SessionPinRpcContract, SessionPinStateSyncContract, UiSessionPinService } from "@harness/session-pin/ui";
import { UiStorageService } from "@harness/ui-storage";
import { UiSessionStatusService } from "@harness/session-status/ui";
import { UiSessionLauncherService } from "@harness/ui-session-launcher";
import { UiTabsService } from "@harness/ui-tabs";
import { UiPrimarySidebarService } from "@harness/ui-primary-sidebar";
import { UiWorkspaceManagerService } from "@harness/ui-workspace";
import { scopeKey } from "@harness/ui-di";
import { SessionsPanel } from "@harness/session-list/ui";
import { createApp, h, provide, ref, shallowReactive } from "vue";
import "../src/style.css";
import "virtual:uno.css";

const openCalls: string[] = [];
const catalog = { synced: true, items: shallowReactive<SessionInfo[]>(Array.from({ length: 30 }, (_, index) => ({
  id: `conversation-${index}`,
}))) };
const digests = shallowReactive(new Map<string, Record<string, unknown>>(
  Array.from({ length: 30 }, (_, index) => [
    `conversation-${index}`,
    {
      [sessionWorkspaceIdField.name]: "project",
      [sessionTitleField.name]: `Conversation ${index + 1}`,
      [sessionCreatedAtField.name]: 30 - index,
      [sessionUpdatedAtField.name]: 30 - index,
    },
  ]),
));
const pins = shallowReactive<Record<string, number>>({});
class LocalTransport extends TransportClient {
  override async call(path: string, options?: TransportCallOptions): Promise<void> {
    const input = JSON.parse(options?.body as string) as { id: string; title?: string };
    const index = catalog.items.findIndex((item) => item.id === input.id);
    if (index < 0) throw new Error(`Unknown conversation: ${input.id}`);
    if (path === "rpc:session-title.rename") {
      digests.set(input.id, { ...(digests.get(input.id) ?? {}), [sessionTitleField.name]: input.title });
      return;
    }
    if (path === `rpc:${SessionPinRpcContract.endpoints.pin.path}`) { pins[input.id] = Date.now(); return; }
    if (path === `rpc:${SessionPinRpcContract.endpoints.unpin.path}`) { delete pins[input.id]; return; }
    throw new Error(`Unexpected request: ${path}`);
  }
  override async *stream(): AsyncIterable<string> {}
}
class LocalCatalogs extends StateSyncClientService {
  override use<T extends StateSyncEndpoints>(contract: StateSyncContract<T>): StateSyncClient<T> {
    if (contract.namespace === SessionsStateSyncContract.namespace) {
      return { items: catalog } as unknown as StateSyncClient<T>;
    }
    if (contract.namespace === SessionDigestStateSyncContract.namespace) {
      return { digests: { synced: true, items: digests } } as unknown as StateSyncClient<T>;
    }
    if (contract.namespace === SessionPinStateSyncContract.namespace) {
      return {
        pinned: {
          synced: true,
          get items() { return new Map(Object.entries(pins)); },
          get: (id: string) => pins[id],
          has: (id: string) => id in pins,
        },
      } as unknown as StateSyncClient<T>;
    }
    throw new Error(`Unexpected catalog: ${contract.namespace}`);
  }
}
const scope = Scope.createRoot();
scope.provideAll([[TransportClient, LocalTransport], RpcClientService, [StateSyncClientService, LocalCatalogs], UiStorageService, UiSessionManagerService, UiSessionDigestService, UiSessionTitleService, UiSessionPinService]);
await scope.ready();
const sessions = scope.get(UiSessionManagerService);
const sessionPin = scope.get(UiSessionPinService);
scope.run(() => sessions.hooks.open.use((session, next) => { openCalls.push(session.id); return next(session); }));
Object.assign(window, { navigationAudit: { openCalls, pin: () => sessionPin.pin("conversation-0") } });
const primaryTab = shallowReactive<{ descriptor?: { sessionId?: string; workspaceId?: string } }>({});
const composer = ref<HTMLInputElement>();
scope.run(() => sessions.hooks.open.use((id) => {
  sessions.activeId.value = id;
  primaryTab.descriptor = { sessionId: id };
  return true;
}));
const workspace = shallowReactive({
  id: "project",
  name: "Harness project",
  executors: [{ folders: [OsFsPath.create({ harnessId: "local" as HarnessId, path: "/project" })] }],
});
const services = new Map<unknown, unknown>([
  [UiSessionManagerService, scope.get(UiSessionManagerService)],
  [UiSessionDigestService, scope.get(UiSessionDigestService)],
  [UiSessionTitleService, scope.get(UiSessionTitleService)],
  [UiSessionPinService, scope.get(UiSessionPinService)],
  [UiSessionStatusService, { present: () => ({ icon: "i-codicon-chat-sparkle" }) }],
  [UiSessionLauncherService, { focusComposer: () => composer.value?.focus() }],
  [UiPrimarySidebarService, { panels: () => [] }],
  [UiTabsService, { get: (id: string) => (id === "primary" ? primaryTab : undefined) }],
  [UiWorkspaceManagerService, {
    workspaces: ref([workspace]), synced: ref(true), activeWorkspaceId: ref("project"), currentWorkspace: ref(workspace),
    getRemoteInfo: () => undefined, getWorkspace: (id: string) => id === workspace.id ? workspace : undefined,
    open: (id: string) => { primaryTab.descriptor = { workspaceId: id }; return true; },
    updateWorkspace: (_id: string, patch: { name?: string }) => {
      if (patch.name !== undefined) workspace.name = patch.name;
      return true;
    },
  }],
]);

createApp({
  setup() {
    provide(scopeKey, { get: (id: unknown) => services.get(id), getOptional: (id: unknown) => services.get(id) } as Scope);
    return () => h("main", { style: "display:flex; height:340px; padding:24px; gap:24px" }, [
      h("aside", { style: "width:300px; display:flex; flex-direction:column; border:1px solid var(--panel-border)" }, [
        h("h2", { style: "padding:8px 12px; font-size:13px" }, "Conversations"), h(SessionsPanel),
      ]),
      h("section", { style: "flex:1; padding:24px; background:var(--surface)" }, [
        h("h1", { style: "font-size:20px; margin-bottom:16px" }, primaryTab.descriptor?.sessionId ? catalog.items.find((session) => session.id === primaryTab.descriptor?.sessionId)?.title : "Harness"),
        h("input", { ref: composer, "aria-label": "Message Harness", placeholder: "Message Harness…" }),
      ]),
    ]);
  },
}).mount("#app");
