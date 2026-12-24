import { brand } from "@harness/brand";
import { Scope } from "@harness/di";
import type { MessageId } from "@harness/llm";
import type { SessionId } from "@harness/session-manager/types";
import type { WorkspaceId } from "@harness/workspace-catalog/types";
import { RpcClientService } from "@harness/rpc";
import { StreamClientService } from "@harness/stream";
import { TransportClient } from "@harness/transport";
import { UiSessionSearchService } from "@harness/session-search/ui";
import { UiSessionDigestService } from "@harness/session-digest/ui";
import { UiSessionManagerService } from "@harness/session-manager/ui";
import { UiWorkspaceManagerService } from "@harness/ui-workspace";
import { UiTabsService } from "@harness/ui-tabs";
import { UiSessionArchiveService } from "@harness/session-archive/ui";
import { UiNotificationService } from "@harness/ui-notifications";
import { scopeKey } from "@harness/ui-di";
import { createApp, h, provide, ref } from "vue";
import SessionSearchPanel from "../../../packages/session-search/src/panels/SessionSearchPanel.vue";
import ArchivedSessionsPanel from "../../../packages/session-archive/src/panels/ArchivedSessionsPanel.vue";
import type { SessionSearchMatch } from "@harness/session-search";
import "../src/style.css";
import "virtual:uno.css";

const first: SessionSearchMatch = { sessionId: brand<SessionId>("first"), workspaceId: brand<WorkspaceId>("default"), title: "First conversation", updatedAt: 1, layer: "user", score: 1, topHits: [{ sessionId: brand<SessionId>("first"), layer: "user", seq: 0, batchIndex: 0, messageId: brand<MessageId>("one"), timestamp: 1, snippet: "Matching message", matchRanges: [], score: 1, source: "persisted" }], hasMoreHits: true };
let finishHits: (value: unknown) => void;
let streamCalls = 0;
const second: SessionSearchMatch = { ...first, sessionId: brand<SessionId>("second"), title: "Second conversation" };
let finishPage: (value: unknown) => void;
let failPage: (reason: Error) => void;
let releaseStream: () => void;
class Rpc extends RpcClientService {
  override use(): any { return { searchSessionHits: () => new Promise((resolve) => { finishHits = resolve; }), searchPage: () => new Promise((resolve, reject) => { finishPage = resolve; failPage = reject; }) }; }
}
class Stream extends StreamClientService {
  override use(): any { return { search: async function* () { streamCalls++; yield { type: "layer", items: [first] }; await new Promise<void>((resolve) => { releaseStream = resolve; }); yield { type: "layer", items: [first] }; yield { type: "done", page: { hasMore: false, nextCursor: null } }; } }; }
}
class LocalTransport extends TransportClient { override async call() {} override async *stream(): AsyncIterable<string> {} }
const scope = Scope.createRoot();
scope.provideAll([[TransportClient, LocalTransport], [RpcClientService, Rpc], [StreamClientService, Stream], UiSessionSearchService]);
await scope.ready();
const search = scope.get(UiSessionSearchService);
const sessions = ref([{ id: brand<SessionId>("first"), workspaceId: brand<WorkspaceId>("default"), title: first.title, createdAt: 1, updatedAt: 1 }]);
const archiveItems = ref([{ session: sessions.value[0], archivedAt: 1 }]);
const services = new Map<unknown, unknown>([
  [UiSessionSearchService, search], [UiSessionManagerService, { sessions }], [UiSessionDigestService, { workspaceId: (id: SessionId) => sessions.value.find(item => item.id === id)?.workspaceId ?? brand<WorkspaceId>("default") }],
  [UiWorkspaceManagerService, { workspaces: ref([{ id: "project", name: "Project" }]), getWorkspace: () => undefined }], [UiTabsService, { openPrimary: () => {} }],
  [UiSessionArchiveService, { useArchived: () => ({ items: archiveItems, synced: ref(true) }), remove: () => { archiveItems.value = []; } }],
  [UiNotificationService, { showMessage: async () => 0 }],
]);
function seed() { search.clear(); search.query.value = "match"; search.searched.value = true; search.results.value = [first, second]; search.expandedSessionIds.value = [first.sessionId]; }
Object.assign(window, { audit: { search, seed, paginate: () => { search.hasMore.value = true; search.nextCursor.value = { layerIndex: 0, innerOffset: 1, generation: 1 }; }, resolvePage: () => finishPage({ items: [{ ...second, sessionId: brand<SessionId>("third"), title: "Third conversation" }], hasMore: false, nextCursor: null }), rejectPage: () => failPage(new Error("Page temporarily unavailable")), releaseStream: () => releaseStream(), streamCalls: () => streamCalls, resolveHits: () => finishHits({ hits: [{ ...first.topHits[0], messageId: brand<MessageId>("two"), snippet: "Additional matching message" }], hasMore: false, nextCursor: null }), exactCount: () => { search.results.value = [{ ...first, totalHits: 35 }]; } } });
seed();
const archive = new URLSearchParams(location.search).has("archive");
createApp({ setup() { provide(scopeKey, { get: (id: unknown) => services.get(id) } as Scope); return () => h("main", { style: "width:360px;min-height:540px;margin:32px;padding:12px;border:1px solid var(--border);background:var(--surface)" }, [h("h2", { style: "padding:4px;font-size:14px" }, archive ? "Archived Conversations" : "Search conversations"), h(archive ? ArchivedSessionsPanel : SessionSearchPanel)]); } }).mount("#app");
