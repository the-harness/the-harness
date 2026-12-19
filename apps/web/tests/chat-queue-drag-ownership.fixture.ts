import type { AgentPresetId } from "@harness/agent-preset/types";
import { brand } from "@harness/brand";
import { createDescriptor, Scope } from "@harness/di";
import { ImageBlock, TextBlock, UserMessage } from "@harness/llm";
import { RpcClientService } from "@harness/rpc";
import {
  StateSyncClientService,
  type StateSyncClient,
  type StateSyncContract,
  type StateSyncEndpoints,
} from "@harness/state-sync";
import { StreamClientService } from "@harness/stream";
import { TransportClient, type TransportCallOptions, type TransportPayload } from "@harness/transport";
import { ChatPanel } from "@harness/ui-chat";
import {
  useAgentPresetHeaderSelectorSlot,
  useAgentPresetLockedBadgeSlot,
} from "@harness/agent-preset/workbench";
import { UiAgentPresetService } from "@harness/agent-preset/ui";
import { UiModelSelectionService } from "@harness/model-selection/ui";
import { UiChatQueueService } from "@harness/chat-queue/ui";
import { UiChatManagerService } from "@harness/ui-chat-manager";
import { useCoreChatServices } from "@harness/ui-chat-workbench/workbench";
import { provideScope } from "@harness/ui-di";
import { UiNotificationService } from "@harness/ui-notifications";
import { UiSessionDigestService } from "@harness/session-digest/ui";
import {
  SessionsStateSyncContract,
  UiSessionManagerService,
} from "@harness/session-manager/ui";
import { UiSessionTitleService } from "@harness/session-title/ui";
import { createTestSession } from "./local-session-catalog.ts";
import { UiStorageService } from "@harness/ui-storage";
import { UiTabsService } from "@harness/ui-tabs";
import { UiThemeService } from "@harness/ui-theme";
import { workbenchServices } from "./workbench.fixture.ts";
import { UiWorkspaceService } from "@harness/ui-workspace";
import { ExtensibleVariants } from "@harness/variants";
import { createApp, h } from "vue";
import { LocalSessionCatalog } from "./local-session-catalog.ts";
import "virtual:uno.css";
import "../src/style.css";

let secondId: string;
let queueTarget: "pending" | "queue" = "queue";

const localSessions = new LocalSessionCatalog();

class QueueTransport extends TransportClient {
  override async call(rawPath: string, body?: TransportPayload): Promise<TransportPayload | void> {
    const path = rawPath;
    const parsed = typeof body === "string" ? JSON.parse(body) : body;
    if (localSessions.request(path, parsed)) return;
    switch (path) {
      case "rpc:workspaceBrowse.readDir":
        return JSON.stringify({ ok: true, value: { entries: [], truncated: false } });
      case "rpc:workspaceBrowse.setSessionRoots":
        return;
      case "rpc:chatTranscript.loadMessages":
        return JSON.stringify({ startIndex: 0, entries: [], nextBefore: null, hasMore: false });
      case "rpc:session-status.acknowledge":
      case "rpc:agentPreset.select":
      case "rpc:modelSelection.configure":
      case "rpc:chatQueue.push":
      case "rpc:chatQueue.update":
      case "rpc:chatQueue.remove":
      case "rpc:chatQueue.move":
      case "rpc:state-sync:chatQueue.pending":
      case "rpc:state-sync:chatQueue.queue":
        return;
      default:
        throw new Error(`Unexpected request: ${path}`);
    }
  }

  override async *stream(
    path: string,
    { scope = [] }: TransportCallOptions = {},
  ): AsyncIterable<string> {
    if (path !== `stream:state-sync:chatQueue.${queueTarget}`) return;
    const label = scope[0] === secondId ? "Second" : "First";
    const items = [1, 2].map((index) =>
      ExtensibleVariants.serialize(
        UserMessage.create({
          id: `queued-${index}`,
          content: [TextBlock.create({ text: `${label} prompt ${index}` })],
        }),
      ),
    );
    yield JSON.stringify({ type: "snapshot", snapshot: { rev: 0, items } });
  }
}

class LocalSessions extends StateSyncClientService {

  override use<T extends StateSyncEndpoints>(contract: StateSyncContract<T>): StateSyncClient<T> {
    if (contract.namespace === SessionsStateSyncContract.namespace) {
      return { items: localSessions } as unknown as StateSyncClient<T>;
    }
    return super.use(contract);
  }
}

const scope = Scope.createRoot();
scope.provideAll([
  [TransportClient, QueueTransport],
  RpcClientService,
  StreamClientService,
  [StateSyncClientService, LocalSessions],
  UiStorageService,
  UiSessionManagerService,
  UiSessionDigestService,
  UiSessionTitleService,
  UiWorkspaceService,
  UiTabsService,
  UiThemeService,
  ...workbenchServices,
  UiNotificationService,
  UiAgentPresetService,
  UiModelSelectionService,
  UiChatManagerService,
]);

export function mountChat(target: "pending" | "queue" = "queue", committed = false): void {
  queueTarget = target;
  scope.setup(() => {
    useCoreChatServices();
    useAgentPresetHeaderSelectorSlot();
    useAgentPresetLockedBadgeSlot();
  });
  const sessions = scope.get(UiSessionManagerService);
  const firstId = createTestSession(scope);
  if (committed) {
    const index = localSessions.items.findIndex((item) => item.id === firstId);
    localSessions.items[index] = { ...localSessions.items[index]!, draft: undefined, presetId: brand<AgentPresetId>("pi") };
  }
  secondId = createTestSession(scope);
  sessions.activeId.value = firstId;
  createApp({
    setup() {
      provideScope(scope);
      return () => h(ChatPanel);
    },
  }).mount("#app");
}

export function selectSecondSession(): void {
  scope.get(UiSessionManagerService).activeId.value = secondId;
}

export function secondQueueReady(): boolean {
  return scope.get(UiChatManagerService).scope(secondId).get(UiChatQueueService).queue.value.length === 2;
}

export function consumeFirstQueuedMessage(): void {
  const current = scope.get(UiSessionManagerService).current.value;
  if (!current) return;
  const queues = scope.get(UiChatManagerService).scope(current.id).get(UiChatQueueService);
  const first = queues.queue.value[0];
  if (first) queues.remove("queue", first.id);
}

export function addQueuedImages(): void {
  const current = scope.get(UiSessionManagerService).current.value;
  if (!current) return;
  const queues = scope.get(UiChatManagerService).scope(current.id).get(UiChatQueueService);
  const first = queues.queue.value[0];
  if (!first) return;
  queues.update(
    "queue",
    first.id,
    UserMessage.create({
      id: first.id,
      content: [
        ...Array.from({ length: 8 }, (_, index) => ImageBlock.create({
          mimeType: "image/png",
          data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=",
          filename: `Screenshot ${index + 1}.png`,
        })),
        ...first.content,
      ],
    }),
  );
}
