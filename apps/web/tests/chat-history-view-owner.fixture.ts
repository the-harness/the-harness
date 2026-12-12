import { brand } from "@harness/brand";
import { Scope } from "@harness/di";
import { TextBlock, UserMessage } from "@harness/llm";
import { RpcClientService } from "@harness/rpc";
import {
  StateSyncClientService,
  type StateSyncClient,
  type StateSyncContract,
  type StateSyncEndpoints,
} from "@harness/state-sync";
import { StreamClientService } from "@harness/stream";
import { TransportClient, type TransportCallOptions, type TransportPayload } from "@harness/transport";
import type { ChatMessagesPage } from "@harness/chat-transcript/types";
import { ChatPanel } from "@harness/ui-chat";
import { ChatTabDescriptor } from "@harness/ui-chat-workbench";
import { UiAgentPresetService } from "@harness/agent-preset/ui";
import { UiModelSelectionService } from "@harness/model-selection/ui";
import { UiChatTranscriptService } from "@harness/chat-transcript/ui";
import { UiChatManagerService } from "@harness/ui-chat-manager";
import { provideScope } from "@harness/ui-di";
import { UiNotificationService } from "@harness/ui-notifications";
import {
  SessionsStateSyncContract,
  SessionDigestStateSyncContract,
  UiSessionsService,
  type SessionId,
} from "@harness/ui-sessions";
import { UiStorageService } from "@harness/ui-storage";
import { UiTabsService, UiWorkbenchService } from "@harness/ui-workbench";
import { UiWorkspaceService } from "@harness/ui-workspace";
import { ExtensibleVariants } from "@harness/variants";
import { createDockview } from "dockview-vue";
import { createApp, h, nextTick } from "vue";
import { LocalSessionCatalog } from "./local-session-catalog.ts";
import "virtual:uno.css";
import "../src/style.css";

function deferredHistory(label: string) {
  return {
    label,
    sessionId: brand<SessionId>(""),
    started: Promise.withResolvers<void>(),
    release: Promise.withResolvers<void>(),
    latestRequests: 0,
  };
}

const first = deferredHistory("First");
const second = deferredHistory("Second");

function historyPage(label: string, older: boolean): ChatMessagesPage {
  const text = `${label} ${older ? "older" : "latest"} prompt`;
  return {
    messages: [
      ExtensibleVariants.serialize(
        UserMessage.create({ id: text, content: [TextBlock.create({ text })] }),
      ),
    ],
    nextBefore: older ? null : 1,
    hasMore: !older,
  };
}

const localSessions = new LocalSessionCatalog();

class HistoryTransport extends TransportClient {
  override async call(path: string, { scope = [], body }: TransportCallOptions = {}): Promise<TransportPayload | void> {
    const parsed = typeof body === "string" ? JSON.parse(body) : body;
    if (localSessions.request(path, parsed)) return;
    switch (path) {
      case "rpc:workspace.browseRoot":
        return JSON.stringify({ root: "/workspace" });
      case "rpc:session-status.acknowledge":
        return;
      case "rpc:chatTranscript.loadMessages": {
        const history = [first, second].find((entry) => entry.sessionId === scope[0]);
        if (!history) throw new Error("No history for this session");
        const older = typeof (parsed as { before?: number }).before === "number";
        if (!older) {
          history.latestRequests += 1;
          if (initialHistoryRetry) {
            if (history === second) return JSON.stringify({ messages: [], nextBefore: null, hasMore: false });
            if (history.latestRequests === 1) throw new Error("History temporarily unavailable");
            await releaseInitialHistory.promise;
          }
        }
        if (older) {
          history.started.resolve();
          await history.release.promise;
        }
        return JSON.stringify(historyPage(history.label, older));
      }
      default:
        throw new Error(`Unexpected request: ${path}`);
    }
  }

  override async *stream(): AsyncIterable<string> {}
}

class LocalSessions extends StateSyncClientService {

  override use<T extends StateSyncEndpoints>(contract: StateSyncContract<T>): StateSyncClient<T> {
    if (contract.namespace === SessionsStateSyncContract.namespace) {
      return { items: { synced: true, items: localSessions.items } } as unknown as StateSyncClient<T>;
    }
    if (contract.namespace === SessionDigestStateSyncContract.namespace) {
      return { digests: { synced: true, items: localSessions.digests } } as unknown as StateSyncClient<T>;
    }
    return super.use(contract);
  }
}

const scope = Scope.createRoot();
scope.provideAll([
  [TransportClient, HistoryTransport],
  RpcClientService,
  StreamClientService,
  [StateSyncClientService, LocalSessions],
  UiStorageService,
  UiSessionsService,
  UiWorkspaceService,
  UiTabsService,
  UiWorkbenchService,
  UiNotificationService,
  UiAgentPresetService,
  UiModelSelectionService,
  UiChatManagerService,
]);

async function prepareHistorySessions(): Promise<void> {
  await scope.ready();
  const sessions = scope.get(UiSessionsService);
  for (const history of [first, second]) {
    history.sessionId = sessions.newSession();
    sessions.renameSession(history.sessionId, `${history.label} conversation`);
  }
  sessions.activeId.value = first.sessionId;
}

export async function mountChat(): Promise<void> {
  await prepareHistorySessions();
  mountHistoryPanel();
}

function mountHistoryPanel(): void {
  createApp({
    setup() {
      provideScope(scope);
      return () => h(ChatPanel);
    },
  }).mount("#app");
}

export async function switchWhileLoading(): Promise<void> {
  await first.started.promise;
  scope.get(UiSessionsService).activeId.value = second.sessionId;
}

export async function finishFirstWhileSecondLoads(): Promise<void> {
  await second.started.promise;
  first.release.resolve();
}

export function firstHistoryLoaded(): boolean {
  const transcript = scope.get(UiChatManagerService).scope(first.sessionId).get(UiChatTranscriptService);
  return transcript.messages.value.some((message) => message.id === "First older prompt");
}

export function finishSecond(): void {
  second.release.resolve();
}

let initialHistoryRetry = false;
let retainedHistoryTabs = false;
const releaseInitialHistory = Promise.withResolvers<void>();

export async function mountInitialHistoryRetry(): Promise<void> {
  initialHistoryRetry = true;
  await mountChat();
}

export async function mountSharedInitialHistoryRetry(): Promise<boolean> {
  initialHistoryRetry = true;
  await prepareHistorySessions();
  const transcript = scope.get(UiChatManagerService).scope(first.sessionId).get(UiChatTranscriptService);
  void transcript.messages.value;
  const request = transcript.loadHistory();
  const shared = request === transcript.loadHistory();
  mountHistoryPanel();
  return shared;
}

export async function mountRetainedHistoryRetry(firstForeground = true): Promise<void> {
  initialHistoryRetry = true;
  retainedHistoryTabs = true;
  await prepareHistorySessions();
  const tabs = scope.get(UiTabsService);
  const container = document.getElementById("app")!;
  container.style.cssText = "width:100vw;height:100vh";
  const dock = createDockview(container, {
    createComponent: () => {
      const element = document.createElement("div");
      let app: ReturnType<typeof createApp> | undefined;
      return {
        element,
        init(parameters) {
          const tab = tabs.get(parameters.params.tabId)!;
          app = createApp({ setup() {
            provideScope(tab.scope);
            return () => h(ChatPanel);
          } });
          app.mount(element);
        },
        dispose() { app?.unmount(); },
      };
    },
  });
  dock.layout(window.innerWidth, window.innerHeight);
  tabs.attach(dock);
  if (firstForeground) {
    await showHistoryConversation("First");
  } else {
    await showHistoryConversation("Second");
    tabs.open(ChatTabDescriptor.create({ sessionId: first.sessionId, title: "First" }), { preserveFocus: true });
    await nextTick();
  }
}

export function historyRequests() {
  return {
    firstLatest: first.latestRequests,
    secondLatest: second.latestRequests,
  };
}

export async function showHistoryConversation(label: "First" | "Second"): Promise<void> {
  const history = label === "First" ? first : second;
  if (retainedHistoryTabs) {
    scope.get(UiTabsService).open(ChatTabDescriptor.create({ sessionId: history.sessionId, title: label }));
  } else {
    scope.get(UiSessionsService).activeId.value = history.sessionId;
  }
  await nextTick();
}

export function finishInitialHistoryRetry(): void {
  releaseInitialHistory.resolve();
}
