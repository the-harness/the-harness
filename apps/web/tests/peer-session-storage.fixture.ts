import { UiAgentPresetService } from "@harness/agent-preset/ui";
import { brand } from "@harness/brand";
import { Scope } from "@harness/di";
import { TextBlock, UserMessage } from "@harness/llm";
import { UiModelSelectionService } from "@harness/model-selection/ui";
import { RpcClientService } from "@harness/rpc";
import { sessionCreatedAtField, sessionWorkspaceIdField } from "@harness/session-digest/types";
import { sessionTitleField } from "@harness/session-title/types";
import { UiSessionStatusService } from "@harness/session-status/ui";
import { StateSyncClientService, SyncedArrayClient, SyncedRecordClient, type StateSyncClient, type StateSyncContract, type StateSyncEndpoints } from "@harness/state-sync";
import { StreamClientService } from "@harness/stream";
import { TransportClient, type TransportCallOptions, type TransportPayload } from "@harness/transport";
import { ChatPanel } from "@harness/ui-chat";
import { UiChatManagerService } from "@harness/ui-chat-manager";
import { provideScope } from "@harness/ui-di";
import { SessionsPanel } from "@harness/ui-explorer";
import { UiNotificationService } from "@harness/ui-notifications";
import { UiSessionLauncherService } from "@harness/ui-session-launcher";
import { SessionDigestStateSyncContract, SessionsStateSyncContract, UiSessionsService, type SessionId, type SessionInfo } from "@harness/ui-sessions";
import { UiStorageService } from "@harness/ui-storage";
import { UiTabsService, UiWorkbenchService } from "@harness/ui-workbench";
import { UiWorkspaceService, WorkspaceStateSyncContract, type WorkspaceId } from "@harness/ui-workspace";
import { ExtensibleVariants } from "@harness/variants";
import { createApp, h, ref } from "vue";
import "../src/style.css";
import "virtual:uno.css";

const existing = new URLSearchParams(location.search).has("existing");
const scope = Scope.createRoot();
const catalog = scope.run(() => new SyncedArrayClient<SessionInfo>())!;
const digests = new SyncedRecordClient<Record<string, unknown>>();
const workspace = { id: "project", name: "Harness project", folders: ["/project"] };
const pendingId = ref(existing ? "saved" : "");
let revision = 1;
let restored = false;

function setDigest(id: string): void {
  digests.receive({ type: "patch", set: { [id]: {
    [sessionWorkspaceIdField.name]: "project",
    [sessionCreatedAtField.name]: 1,
    [sessionTitleField.name]: "Saved conversation",
  } } });
}

catalog.reset({ rev: revision, items: existing ? [{ id: "saved" }] : [] });
if (existing) setDigest("saved");

class LocalTransport extends TransportClient {
  override async call(path: string, options?: TransportCallOptions): Promise<TransportPayload | void> {
    const input = typeof options?.body === "string" ? JSON.parse(options.body) : undefined;
    if (path === "rpc:session-digest.init") {
      setDigest(input.id);
      return;
    }
    if (path === "rpc:sessions.create") return;
    if (path === "rpc:composerDraft.get") return JSON.stringify([]);
    if (path === "rpc:composerDraft.set" || path === "rpc:session-status.acknowledge") return;
    if (path === "rpc:chatTranscript.loadMessages") {
      const text = restored ? "After peer restore" : "Before peer removal";
      return JSON.stringify({ messages: [ExtensibleVariants.serialize(UserMessage.create({
        id: text, content: [TextBlock.create({ text })],
      }))], nextBefore: null, hasMore: false });
    }
    if (path === "rpc:workspace.browseRoot") return JSON.stringify({ root: "/project" });
    throw new Error(`Unexpected request: ${path}`);
  }
  override async *stream(): AsyncIterable<string> {}
}

class Catalogs extends StateSyncClientService {
  override use<T extends StateSyncEndpoints>(contract: StateSyncContract<T>): StateSyncClient<T> {
    if (contract.namespace === SessionsStateSyncContract.namespace) return { items: catalog } as unknown as StateSyncClient<T>;
    if (contract.namespace === SessionDigestStateSyncContract.namespace) return { digests } as unknown as StateSyncClient<T>;
    if (contract.namespace === WorkspaceStateSyncContract.namespace) return { items: { items: [workspace], synced: true } } as unknown as StateSyncClient<T>;
    return super.use(contract);
  }
}

scope.provideAll([
  [TransportClient, LocalTransport], RpcClientService, StreamClientService,
  [StateSyncClientService, Catalogs], UiStorageService, UiWorkspaceService, UiSessionsService,
  UiSessionStatusService, UiAgentPresetService, UiModelSelectionService, UiChatManagerService,
  UiSessionLauncherService, UiNotificationService, UiTabsService, UiWorkbenchService,
]);
await scope.ready();
const sessions = scope.get(UiSessionsService);
if (existing) sessions.activeId.value = brand<SessionId>("saved");

function createConversation(): void {
  pendingId.value = sessions.newSession(brand<WorkspaceId>("project"));
}
function confirmConversation(): void {
  catalog.receive({ rev: ++revision, ops: [{ type: "insert", id: pendingId.value, beforeId: null, item: { id: pendingId.value } }] });
}
function removeFromPeer(): void {
  catalog.receive({ rev: ++revision, ops: [{ type: "remove", id: pendingId.value }] });
}
function restoreFromPeer(): void {
  restored = true;
  catalog.receive({ rev: ++revision, ops: [{ type: "insert", id: pendingId.value, beforeId: null, item: { id: pendingId.value } }] });
  sessions.activeId.value = pendingId.value;
}

createApp({ setup() {
  provideScope(scope);
  return () => h("main", { style: "height:720px;padding:24px;display:flex;flex-direction:column;gap:16px" }, [
    h("nav", { style: "display:flex;gap:12px" }, [
      h("button", { onClick: createConversation }, "New conversation"),
      h("button", { onClick: confirmConversation }, "Confirm creation"),
      h("button", { onClick: removeFromPeer }, "Remove from peer"),
      h("button", { onClick: restoreFromPeer }, "Restore from peer"),
    ]),
    h("div", { style: "display:flex;flex:1;min-height:0;border:1px solid var(--border)" }, [
      h("aside", { style: "width:280px;display:flex;flex-direction:column;border-right:1px solid var(--border)" }, [h(SessionsPanel)]),
      h(ChatPanel, { style: "flex:1;min-width:0" }, { welcome: () => h("h1", { style: "padding:24px;font-size:20px" }, "Welcome") }),
    ]),
  ]);
} }).mount("#app");
