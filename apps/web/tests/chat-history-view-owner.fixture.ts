import { brand } from "@harness/brand";
import { Scope } from "@harness/di";
import { TextBlock, UserMessage, type MessageId } from "@harness/llm";
import { RpcClientService } from "@harness/rpc";
import {
  StateSyncClientService,
  type StateSyncClient,
  type StateSyncContract,
  type StateSyncEndpoints,
} from "@harness/state-sync";
import { StreamClientService } from "@harness/stream";
import { TransportClient, type TransportCallOptions, type TransportPayload } from "@harness/transport";
import { ChatTranscriptEvent, ChatTranscriptUpdate, type ChatMessagesPage } from "@harness/chat-transcript/types";
import { ChatPanel } from "@harness/ui-chat";
import { ChatTabDescriptor } from "@harness/ui-chat-workbench";
import { UiAgentPresetService } from "@harness/agent-preset/ui";
import { UiModelSelectionService } from "@harness/model-selection/ui";
import { UiChatTranscriptService } from "@harness/chat-transcript/ui";
import { UiChatManagerService } from "@harness/ui-chat-manager";
import { useCoreChatServices } from "@harness/ui-chat-workbench/workbench";
import { provideScope } from "@harness/ui-di";
import { UiNotificationService } from "@harness/ui-notifications";
import {
  SessionDigestStateSyncContract,
  UiSessionDigestService,
} from "@harness/session-digest/ui";
import {
  SessionsStateSyncContract,
  UiSessionManagerService,
  type SessionId,
} from "@harness/session-manager/ui";
import { UiSessionTitleService } from "@harness/session-title/ui";
import { UiStorageService } from "@harness/ui-storage";
import { UiTabsService } from "@harness/ui-tabs";
import { UiThemeService } from "@harness/ui-theme";
import { workbenchServices } from "./workbench.fixture.ts";
import { UiWorkspaceManagerService } from "@harness/ui-workspace";
import { ExtensibleVariants } from "@harness/variants";
import { createDockview } from "dockview-vue";
import { createApp, h, nextTick } from "vue";
import { createTestSession, LocalSessionCatalog } from "./local-session-catalog.ts";
import "virtual:uno.css";
import "../src/style.css";

function deferredHistory(label: string) {
  return {
    label,
    sessionId: brand<SessionId>(""),
    started: Promise.withResolvers<void>(),
    release: Promise.withResolvers<void>(),
    streamStarts: 0,
  };
}

const first = deferredHistory("First");
const second = deferredHistory("Second");

function historyPage(label: string, older: boolean): ChatMessagesPage {
  const text = `${label} ${older ? "older" : "latest"} prompt`;
  const message = UserMessage.create({ id: brand<MessageId>(text), content: [TextBlock.create({ text })] });
  const index = older ? 0 : 1;
  return {
    startIndex: index,
    entries: [{ index, message: ExtensibleVariants.serialize(message) }],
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
      case "rpc:workspaceBrowse.readDir":
        return JSON.stringify({ ok: true, value: { entries: [], truncated: false } });
      case "rpc:workspaceBrowse.setSessionRoots":
        return;
      case "rpc:session-status.acknowledge":
        return;
      case "rpc:chatTranscript.loadMessages": {
        const history = [first, second].find((entry) => entry.sessionId === scope[0]);
        if (!history) throw new Error("No history for this session");
        if (typeof (parsed as { before?: number }).before !== "number") throw new Error("Initial history arrives with the stream");
        history.started.resolve();
        await history.release.promise;
        return JSON.stringify(historyPage(history.label, true));
      }
      default:
        throw new Error(`Unexpected request: ${path}`);
    }
  }

  // One long-lived subscription per session; it opens with the committed tail and stays open.
  override async *stream(route: string, { scope = [], signal }: TransportCallOptions = {}): AsyncIterable<string> {
    if (route !== "stream:chatTranscript.subscribe") return;
    const history = [first, second].find((entry) => entry.sessionId === scope[0]);
    if (!history) throw new Error("No history for this session");
    history.streamStarts += 1;
    if (initialHistoryRetry && history === first && history.streamStarts === 1) {
      throw new Error("History temporarily unavailable");
    }
    // Retry mode keeps the second conversation empty so it never competes for the retry.
    const empty = initialHistoryRetry && history === second;
    const text = `${history.label} latest prompt`;
    const fillerCount = initialHistoryRetry ? 0 : 25;
    const messages = empty
      ? []
      : [
          ...Array.from({ length: fillerCount }, (_, i) => ({
            index: i + 1,
            message: UserMessage.create({
              id: brand<MessageId>(`${history.label}-filler-${i}`),
              content: [TextBlock.create({ text: `${history.label} filler prompt ${i + 1}` })],
            }),
          })),
          {
            index: fillerCount + 1,
            message: UserMessage.create({ id: brand<MessageId>(text), content: [TextBlock.create({ text })] }),
          },
        ];
    yield JSON.stringify(ChatTranscriptEvent.serialize(ChatTranscriptUpdate.create({
      startIndex: empty ? 0 : 1,
      messages,
    })));
    if (signal?.aborted) return;
    await new Promise<void>((resolve) => signal?.addEventListener("abort", () => resolve(), { once: true }));
  }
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
  UiSessionManagerService,
  UiSessionDigestService,
  UiSessionTitleService,
  UiWorkspaceManagerService,
  UiTabsService,
  UiThemeService,
  ...workbenchServices,
  UiNotificationService,
  UiAgentPresetService,
  UiModelSelectionService,
  UiChatManagerService,
]);
scope.setup(() => {
  useCoreChatServices();
});

async function prepareHistorySessions(): Promise<void> {
  await scope.ready();
  const sessions = scope.get(UiSessionManagerService);
  const titles = scope.get(UiSessionTitleService);
  for (const history of [first, second]) {
    history.sessionId = createTestSession(scope);
    // Transcript services are provided only for non-draft sessions; these fixtures render history.
    const index = localSessions.items.findIndex((item) => item.id === history.sessionId);
    if (index === -1) localSessions.items.unshift({ id: history.sessionId });
    else localSessions.items[index] = { id: history.sessionId };
    void titles.rename(history.sessionId, `${history.label} conversation`);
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
  scope.get(UiSessionManagerService).activeId.value = second.sessionId;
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

export async function mountInitialHistoryRetry(): Promise<void> {
  initialHistoryRetry = true;
  await mountChat();
}

export async function mountSharedInitialHistoryRetry(): Promise<boolean> {
  initialHistoryRetry = true;
  await prepareHistorySessions();
  const transcript = scope.get(UiChatManagerService).scope(first.sessionId).get(UiChatTranscriptService);
  void transcript.loadHistory();
  void transcript.loadHistory();
  await new Promise((resolve) => setTimeout(resolve, 50));
  const shared = first.streamStarts === 1;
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
    firstStarts: first.streamStarts,
    secondStarts: second.streamStarts,
  };
}

export async function showHistoryConversation(label: "First" | "Second"): Promise<void> {
  const history = label === "First" ? first : second;
  if (retainedHistoryTabs) {
    scope.get(UiTabsService).open(ChatTabDescriptor.create({ sessionId: history.sessionId, title: label }));
  } else {
    scope.get(UiSessionManagerService).activeId.value = history.sessionId;
  }
  await nextTick();
}
