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
import { extractScopedPath, TransportClient, type TransportPayload } from "@harness/transport";
import { ChatPanel } from "@harness/ui-chat";
import {
  useAgentPresetHeaderSelectorSlot,
  useAgentPresetLockedBadgeSlot,
} from "@harness/agent-preset/workbench";
import { UiAgentPresetService } from "@harness/agent-preset/ui";
import { UiModelSelectionService } from "@harness/model-selection/ui";
import { UiChatQueueService } from "@harness/chat-queue/ui";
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

let secondId: string;
let queueTarget: "pending" | "queue" = "queue";

const localSessions = new LocalSessionCatalog();

class QueueTransport extends TransportClient {
  override async call(rawPath: string, body?: TransportPayload): Promise<TransportPayload | void> {
    const { path } = extractScopedPath([], rawPath);
    const parsed = typeof body === "string" ? JSON.parse(body) : body;
    if (localSessions.request(path, parsed)) return;
    switch (path) {
      case "rpc:workspace.browseRoot":
        return JSON.stringify({ root: "/workspace" });
      case "rpc:chatTranscript.loadMessages":
        return JSON.stringify({ messages: [], nextBefore: null, hasMore: false });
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

  override async *stream(rawPath: string): AsyncIterable<string> {
    const { scope, path } = extractScopedPath([], rawPath);
    if (path !== `/stream/state-sync:chatQueue.${queueTarget}`) return;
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
  UiSessionsService,
  UiWorkspaceService,
  UiTabsService,
  UiWorkbenchService,
  UiNotificationService,
  UiAgentPresetService,
  UiModelSelectionService,
  UiChatManagerService,
]);

export function mountChat(target: "pending" | "queue" = "queue", committed = false): void {
  queueTarget = target;
  scope.setup(() => {
    useAgentPresetHeaderSelectorSlot();
    useAgentPresetLockedBadgeSlot();
  });
  const sessions = scope.get(UiSessionsService);
  const firstId = sessions.newSession();
  if (committed) {
    const index = localSessions.items.findIndex((item) => item.id === firstId);
    localSessions.items[index] = { ...localSessions.items[index]!, draft: undefined, presetId: "pi" };
  }
  secondId = sessions.newSession();
  sessions.activeId.value = firstId;
  createApp({
    setup() {
      provideScope(scope);
      return () => h(ChatPanel);
    },
  }).mount("#app");
}

export function selectSecondSession(): void {
  scope.get(UiSessionsService).activeId.value = secondId;
}

export function secondQueueReady(): boolean {
  return scope.get(UiChatManagerService).scope(secondId).get(UiChatQueueService).queue.value.length === 2;
}

export function consumeFirstQueuedMessage(): void {
  const current = scope.get(UiSessionsService).current.value;
  if (!current) return;
  const queues = scope.get(UiChatManagerService).scope(current.id).get(UiChatQueueService);
  const first = queues.queue.value[0];
  if (first) queues.remove("queue", first.id);
}

export function addQueuedImages(): void {
  const current = scope.get(UiSessionsService).current.value;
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
