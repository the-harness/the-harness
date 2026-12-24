import { UiAgentPresetService } from "@harness/agent-preset/ui";
import { brand } from "@harness/brand";
import { Scope } from "@harness/di";
import { OsFsPath } from "@harness/fs";
import type { HarnessId } from "@harness/harness-identity/types";
import { TextBlock, UserMessage } from "@harness/llm";
import { UiModelSelectionService } from "@harness/model-selection/ui";
import { RpcClientService } from "@harness/rpc";
import { sessionCreatedAtField, sessionWorkspaceIdField } from "@harness/session-digest/types";
import { sessionTitleField } from "@harness/session-title/types";
import { UiSessionStatusService } from "@harness/session-status/ui";
import { StateSyncClientService, SyncedArrayClient, SyncedRecordClient, type StateSyncClient, type StateSyncContract, type StateSyncEndpoints } from "@harness/state-sync";
import { ChatTranscriptEvent, ChatTranscriptUpdate } from "@harness/chat-transcript/types";
import { StreamClientService } from "@harness/stream";
import { TransportClient, type TransportCallOptions, type TransportPayload } from "@harness/transport";
import { ChatPanel } from "@harness/ui-chat";
import { UiChatManagerService } from "@harness/ui-chat-manager";
import { useCoreChatServices } from "@harness/ui-chat-workbench/workbench";
import { provideScope } from "@harness/ui-di";
import { SessionsPanel } from "@harness/ui-session-tree";
import { UiNotificationService } from "@harness/ui-notifications";
import { UiSessionLauncherService } from "@harness/ui-session-launcher";
import { SessionDigestStateSyncContract, UiSessionDigestService } from "@harness/session-digest/ui";
import { SessionsStateSyncContract, UiSessionManagerService, type SessionId, type SessionInfo } from "@harness/session-manager/ui";
import { UiSessionTitleService } from "@harness/session-title/ui";
import { createTestSession } from "./local-session-catalog.ts";
import { UiStorageService } from "@harness/ui-storage";
import { UiTabsService } from "@harness/ui-tabs";
import { UiThemeService } from "@harness/ui-theme";
import { workbenchServices } from "./workbench.fixture.ts";
import { UiWorkspaceManagerService, WorkspaceStateSyncContract } from "@harness/ui-workspace";
import type { WorkspaceId } from "@harness/workspace-catalog/types";
import { ExtensibleVariants } from "@harness/variants";
import { createApp, h, ref } from "vue";
import "../src/style.css";
import "virtual:uno.css";

const existing = new URLSearchParams(location.search).has("existing");
const scope = Scope.createRoot();
const catalog = scope.run(() => new SyncedArrayClient<SessionInfo>())!;
const digests = new SyncedRecordClient<Record<string, unknown>>();
const workspace = {
  id: brand<WorkspaceId>("project"),
  name: "Harness project",
  executors: [{ folders: [OsFsPath.create({ harnessId: "local" as HarnessId, path: "/project" })] }],
};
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
      const message = UserMessage.create({ id: text, content: [TextBlock.create({ text })] });
      return JSON.stringify({
        revision: 0,
        startIndex: 0,
        entries: [{ index: 0, message: ExtensibleVariants.serialize(message) }],
        nextBefore: null,
        hasMore: false,
      });
    }
    if (path === "rpc:workspaceBrowse.readDir") {
      return JSON.stringify({ ok: true, value: { entries: [], truncated: false } });
    }
    if (path === "rpc:workspaceBrowse.setSessionRoots") return;
    throw new Error(`Unexpected request: ${path}`);
  }
  // History arrives with the subscription; the page RPC only serves older pages.
  override async *stream(path: string): AsyncIterable<string> {
    if (!path.includes("chatTranscript.subscribe")) return;
    const text = restored ? "After peer restore" : "Before peer removal";
    yield JSON.stringify(ChatTranscriptEvent.serialize(ChatTranscriptUpdate.create({
      startIndex: 0,
      messages: [{ index: 0, message: UserMessage.create({ id: text, content: [TextBlock.create({ text })] }) }],
    })));
  }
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
  [StateSyncClientService, Catalogs], UiStorageService, UiWorkspaceManagerService, UiSessionManagerService, UiSessionDigestService, UiSessionTitleService,
  UiSessionStatusService, UiAgentPresetService, UiModelSelectionService, UiChatManagerService,
  UiSessionLauncherService, UiNotificationService, UiTabsService, UiThemeService, ...workbenchServices,
]);
scope.setup(() => {
  useCoreChatServices();
});
await scope.ready();
const sessions = scope.get(UiSessionManagerService);
if (existing) sessions.activeId.value = brand<SessionId>("saved");

function createConversation(): void {
  pendingId.value = createTestSession(scope, brand<WorkspaceId>("project"));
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
