import { brand } from "@harness/brand";
import { Scope } from "@harness/di";
import type { MessageId } from "@harness/llm";
import type { SessionId } from "@harness/session-manager/types";
import type { WorkspaceId } from "@harness/workspace-catalog/types";
import { RpcClientService } from "@harness/rpc";
import { TransportClient } from "@harness/transport";
import { StreamClientService } from "@harness/stream";
import { UiSessionSearchService } from "@harness/session-search/ui";
import { UiSessionDigestService } from "@harness/session-digest/ui";
import { UiSessionManagerService } from "@harness/session-manager/ui";
import { UiWorkspaceManagerService } from "@harness/ui-workspace";
import { UiTabsService } from "@harness/ui-tabs";
import { scopeKey } from "@harness/ui-di";
import { createApp, h, provide, ref } from "vue";
import SessionSearchPanel from "../../../packages/session-search/src/panels/SessionSearchPanel.vue";
import type { SearchHit, SessionSearchMatch } from "@harness/session-search";
import "../src/style.css";
import "virtual:uno.css";

const hit = (text: string): SearchHit => ({ sessionId: brand<SessionId>("conversation"), layer: "user", seq: 0, batchIndex: 0, messageId: brand<MessageId>(text), timestamp: 1, snippet: text, matchRanges: [], score: 1, source: "persisted" });
const match: SessionSearchMatch = { sessionId: brand<SessionId>("conversation"), workspaceId: brand<WorkspaceId>("default"), title: "Recovery conversation", updatedAt: 1, layer: "user", score: 1, topHits: [hit("Original matching message")], hasMoreHits: true };
let resolveHits: (value: unknown) => void;
let rejectHits: (reason: Error) => void;
let releaseStream: () => void;
class Rpc extends RpcClientService {
  override use(): any { return { searchPage: async () => ({ items: [{ ...match, sessionId: brand<SessionId>("second"), title: "Second page conversation" }], hasMore: false, nextCursor: null }), searchSessionHits: () => new Promise((resolve, reject) => { resolveHits = resolve; rejectHits = reject; }) }; }
}
class Stream extends StreamClientService {
  override use(): any { return { search: async function* (input: { query: string }) { if (input.query !== "original") { await new Promise(() => {}); return; } yield { type: "layer", items: [match] }; await new Promise<void>((resolve) => { releaseStream = resolve; }); yield { type: "layer", items: [match] }; yield { type: "done", page: { hasMore: false, nextCursor: null } }; } }; }
}
class LocalTransport extends TransportClient { override async call() {} override async *stream(): AsyncIterable<string> {} }
const scope = Scope.createRoot();
scope.provideAll([[TransportClient, LocalTransport], [RpcClientService, Rpc], [StreamClientService, Stream], UiSessionSearchService]);
await scope.ready();
const search = scope.get(UiSessionSearchService);
const services = new Map<unknown, unknown>([
  [UiSessionSearchService, search], [UiSessionManagerService, { sessions: ref([]) }], [UiSessionDigestService, { workspaceId: () => brand<WorkspaceId>("default") }],
  [UiWorkspaceManagerService, { workspaces: ref([]) }], [UiTabsService, { openPrimary: () => {} }],
]);
function seed() { search.clear(); search.query.value = "original"; search.searched.value = true; search.results.value = [match]; search.expandedSessionIds.value = [match.sessionId]; }
Object.assign(window, { recovery: { seed, search, paginate: () => { search.hasMore.value = true; search.nextCursor.value = { layerIndex: 0, innerOffset: 1, generation: 1 }; }, resolveHits: () => resolveHits({ hits: [hit("STALE result from previous query")], hasMore: false, nextCursor: null }), rejectHits: () => rejectHits(new Error("STALE request failed")), releaseStream: () => releaseStream() } });
seed();
createApp({ setup() { provide(scopeKey, { get: (id: unknown) => services.get(id) } as Scope); return () => h("main", { style: "width:340px;height:660px;margin:32px;border:1px solid var(--border);background:var(--surface)" }, [h("h2", { style: "padding:12px;font-size:13px" }, "Search conversations"), h(SessionSearchPanel)]); } }).mount("#app");
