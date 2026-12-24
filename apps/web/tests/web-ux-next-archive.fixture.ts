import { Scope } from "@harness/di";
import { RpcClientService } from "@harness/rpc";
import { StateSyncClientService, type StateSyncClient, type StateSyncContract, type StateSyncEndpoints } from "@harness/state-sync";
import { TransportClient, type TransportCallOptions } from "@harness/transport";
import { SessionsStateSyncContract, UiSessionManagerService } from "@harness/session-manager/ui";
import { UiSessionTitleService } from "@harness/session-title/ui";
import { UiStorageService } from "@harness/ui-storage";
import { UiSessionArchiveService, SessionArchiveStateSyncContract, type ArchivedSessionRecord } from "@harness/session-archive/ui";
import { sessionUpdatedAtField } from "@harness/session-digest/types";
import { sessionCreatedAtField, sessionWorkspaceIdField } from "@harness/session-digest/types";
import { sessionTitleField } from "@harness/session-title/types";
import { UiWorkspaceManagerService } from "@harness/ui-workspace";
import { NotificationCenter, UiNotificationService } from "@harness/ui-notifications";
import { scopeKey } from "@harness/ui-di";
import { SessionDigestStateSyncContract, UiSessionDigestService } from "@harness/session-digest/ui";
import { createApp, h, provide, ref, shallowReactive } from "vue";
import ArchivedSessionsPanel from "../../../packages/session-archive/src/panels/ArchivedSessionsPanel.vue";
import "../src/style.css";
import "virtual:uno.css";

const loading = new URLSearchParams(location.search).has("loading");
const rejectCalls = new URLSearchParams(location.search).has("reject");
let rejectCall: () => void;
let resolveCall: () => void;
const baseFields = {
  [sessionWorkspaceIdField.name]: "project",
  [sessionCreatedAtField.name]: 1,
  [sessionUpdatedAtField.name]: 1,
};
const parent: ArchivedSessionRecord = { id: "parent", archivedAt: 2 };
const child: ArchivedSessionRecord = { id: "child", parentId: "parent", archivedAt: 1 };
const digests = shallowReactive(new Map<string, Record<string, unknown>>([
  ["parent", { ...baseFields, [sessionTitleField.name]: "Design review" }],
  ["child", { ...baseFields, [sessionTitleField.name]: "Follow-up discussion" }],
]));
const archived = shallowReactive({ synced: !loading, items: loading ? [] as ArchivedSessionRecord[] : [parent, child] });
const active = shallowReactive({ synced: true, items: [] });
const calls: string[] = [];
class Catalogs extends StateSyncClientService {
  override use<T extends StateSyncEndpoints>(contract: StateSyncContract<T>): StateSyncClient<T> {
    if (contract.namespace === SessionDigestStateSyncContract.namespace) {
      return { digests: { synced: true, items: digests } } as unknown as StateSyncClient<T>;
    }
    if (contract.namespace !== SessionArchiveStateSyncContract.namespace && contract.namespace !== SessionsStateSyncContract.namespace) throw new Error(`Unexpected catalog: ${contract.namespace}`);
    return { items: contract.namespace === SessionArchiveStateSyncContract.namespace ? archived : active } as unknown as StateSyncClient<T>;
  }
}
class Transport extends TransportClient {
  override async call(route: string, options?: TransportCallOptions): Promise<void> {
    const { id } = JSON.parse(options?.body as string) as { id: string };
    calls.push(id);
    if (route !== "rpc:session-archive.unarchive" && route !== "rpc:session-archive.remove") throw new Error(`Unexpected call: ${route}`);
    if (rejectCalls) await new Promise<void>((resolve, reject) => {
      rejectCall = () => reject(new Error(`${route.endsWith(".remove") ? "Deletion" : "Restoration"} failed: connection lost.`));
      resolveCall = resolve;
    });
    if (id === "child" && archived.items.some((item) => item.id === "parent")) return;
    archived.items = archived.items.filter((item) => item.id !== id);
  }
  override async *stream(): AsyncIterable<string> {}
}
const scope = Scope.createRoot();
scope.provideAll([[TransportClient, Transport], RpcClientService, [StateSyncClientService, Catalogs], UiStorageService, UiSessionManagerService, UiSessionDigestService, UiSessionTitleService, UiSessionArchiveService, UiNotificationService]);
await scope.ready();
const services = new Map<unknown, unknown>([
  [UiSessionArchiveService, scope.get(UiSessionArchiveService)],
  [UiWorkspaceManagerService, { workspaces: ref([{ id: "project", name: "Harness" }]), getWorkspace: () => ({ name: "Harness" }) }],
  [UiNotificationService, scope.get(UiNotificationService)],
]);
Object.assign(window, { archiveAudit: { calls, rejectCall: () => rejectCall(), resolveCall: () => resolveCall(), resolve: () => { archived.items = [parent, child]; archived.synced = true; } } });
createApp({ setup() {
  provide(scopeKey, { get: (id: unknown) => services.get(id) } as Scope);
  return () => h("main", { style: "width:min(540px,calc(100vw - 48px));margin:24px;padding:12px;border:1px solid var(--border);background:var(--surface)" }, [h(ArchivedSessionsPanel), h(NotificationCenter)]);
} }).mount("#app");
