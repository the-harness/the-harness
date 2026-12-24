import { Scope } from "@harness/di";
import { RpcClientService } from "@harness/rpc";
import { StreamClientService } from "@harness/stream";
import { TransportClient } from "@harness/transport";
import { UiSessionSearchService } from "@harness/session-search/ui";
import { brand } from "@harness/brand";
import { UiSessionDigestService } from "@harness/session-digest/ui";
import { UiSessionManagerService } from "@harness/session-manager/ui";
import type { WorkspaceId } from "@harness/workspace-catalog/types";
import { UiWorkspaceManagerService } from "@harness/ui-workspace";
import { UiTabsService } from "@harness/ui-tabs";
import { scopeKey } from "@harness/ui-di";
import { createApp, h, provide, ref } from "vue";
import SessionSearchPanel from "../../../packages/session-search/src/panels/SessionSearchPanel.vue";
import "../src/style.css";
import "virtual:uno.css";

async function request(method: string, input: unknown): Promise<any> {
  const response = await fetch("/session-search-audit", { method: "POST", body: JSON.stringify({ method, input }) });
  if (!response.ok) throw new Error(await response.text());
  return response.json();
}
class Rpc extends RpcClientService {
  override use(): any { return {
    searchPage: (input: object) => request("page", { ...input, limit: 2 }),
    searchSessionHits: (input: object) => request("hits", input),
  }; }
}
class Stream extends StreamClientService {
  override use(): any { return { search: async function* (input: object) {
    for (const event of await request("stream", { ...input, limit: 2 })) yield event;
  } }; }
}
class Transport extends TransportClient { override async call() {} override async *stream(): AsyncIterable<string> {} }
const scope = Scope.createRoot();
scope.provideAll([[TransportClient, Transport], [RpcClientService, Rpc], [StreamClientService, Stream], UiSessionSearchService]);
await scope.ready();
const search = scope.get(UiSessionSearchService);
const services = new Map<unknown, unknown>([
  [UiSessionSearchService, search], [UiSessionManagerService, { sessions: ref([]) }], [UiSessionDigestService, { workspaceId: () => brand<WorkspaceId>("default") }],
  [UiWorkspaceManagerService, { workspaces: ref([]) }], [UiTabsService, { openPrimary: () => {} }],
]);
Object.assign(window, { sessionSearchAudit: { search } });
createApp({ setup() {
  provide(scopeKey, { get: (id: unknown) => services.get(id) } as Scope);
  return () => h("main", { style: "width:420px;height:800px;margin:24px;border:1px solid var(--border);background:var(--surface)" }, [h("h2", { style: "padding:12px;font-size:13px" }, "Search conversations"), h(SessionSearchPanel)]);
} }).mount("#app");
