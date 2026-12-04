import { createDescriptor, createRootScope } from "@harness/di";
import { TextBlock, UserMessage } from "@harness/llm";
import { RpcClientService } from "@harness/rpc";
import {
  StateSyncClientService,
  type StateSyncClient,
  type StateSyncContract,
  type StateSyncEndpoints,
} from "@harness/state-sync";
import { StreamClientService } from "@harness/stream";
import { extractScopedPath, Transport, type TransportPayload } from "@harness/transport";
import type { ChatMessagesPage } from "@harness/chat-session/types";
import { ChatPanel } from "@harness/ui-chat";
import { UiAgentPresetService } from "@harness/agent-preset/ui";
import { UiModelSelectionService } from "@harness/model-selection/ui";
import { UiChatManagerService } from "@harness/ui-chat-manager";
import { provideScope } from "@harness/ui-di";
import { UiNotificationService } from "@harness/ui-notifications";
import {
  SessionsStateSyncContract,
  UiSessionsService,
} from "@harness/ui-sessions";
import { UiStorageService } from "@harness/ui-storage";
import { UiTabsService, UiWorkbenchService } from "@harness/ui-workbench";
import { UiWorkspaceService } from "@harness/ui-workspace";
import { ExtensibleVariants } from "@harness/variants";
import { createApp, h } from "vue";
import { LocalSessionCatalog } from "./local-session-catalog.ts";
import "virtual:uno.css";
import "../src/style.css";

function deferredHistory(label: string) {
  return {
    label,
    sessionId: "",
    started: Promise.withResolvers<void>(),
    release: Promise.withResolvers<void>(),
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

class HistoryTransport extends Transport {
  override async call(rawPath: string, body?: TransportPayload): Promise<TransportPayload | void> {
    const { scope, path } = extractScopedPath([], rawPath);
    const parsed = typeof body === "string" ? JSON.parse(body) : body;
    if (localSessions.request(path, parsed)) return;
    switch (path) {
      case "/rpc/workspace.browseRoot":
        return JSON.stringify({ root: "/workspace" });
      case "/rpc/chat.listModels":
      case "/rpc/chat.listPresets":
        return JSON.stringify([]);
      case "/rpc/chat.acknowledgeStatus":
        return;
      case "/rpc/chat.loadMessages": {
        const history = [first, second].find((entry) => entry.sessionId === scope[0]);
        if (!history) throw new Error("No history for this session");
        const older = typeof (parsed as { before?: number }).before === "number";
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
      return { items: localSessions } as unknown as StateSyncClient<T>;
    }
    return super.use(contract);
  }
}

const scope = createRootScope();
scope.provideAll([
  [Transport, HistoryTransport],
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

export function mountChat(): void {
  const sessions = scope.get(UiSessionsService);
  for (const history of [first, second]) {
    history.sessionId = sessions.newSession();
    sessions.renameSession(history.sessionId, `${history.label} conversation`);
  }
  sessions.activeId.value = first.sessionId;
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
  const transcript = scope.get(UiChatManagerService).transcript(first.sessionId);
  return transcript.messages.value.some((message) => message.id === "First older prompt");
}

export function finishSecond(): void {
  second.release.resolve();
}
