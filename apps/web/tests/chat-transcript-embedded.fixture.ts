import { ChatTranscriptEvent, ChatTranscriptUpdate } from "@harness/chat-transcript/types";
import { ChatMessageSlot } from "@harness/chat-transcript/ui";
import { ChatControlStateSyncContract } from "@harness/chat-control/contract";
import { Scope } from "@harness/di";
import { AssistantMessage, Message, TextBlock, UserMessage } from "@harness/llm";
import { RpcClientService } from "@harness/rpc";
import {
  StateSyncClientService,
  type StateSyncClient,
  type StateSyncContract,
  type StateSyncEndpoints,
} from "@harness/state-sync";
import { StreamClientService } from "@harness/stream";
import { TransportClient, type TransportCallOptions, type TransportPayload } from "@harness/transport";
import { UiAgentPresetService } from "@harness/agent-preset/ui";
import { ChatPanel } from "@harness/ui-chat";
import { UiChatManagerService } from "@harness/ui-chat-manager";
import { useCoreChatServices } from "@harness/ui-chat-workbench/workbench";
import { provideScope } from "@harness/ui-di";
import { Menu, MenuAction } from "@harness/ui-menu";
import { UiModelSelectionService } from "@harness/model-selection/ui";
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
import { MarkdownHighlighterService } from "@harness/ui-markdown";
import { UiStorageService } from "@harness/ui-storage";
import { UiTabsService } from "@harness/ui-tabs";
import { UiThemeService } from "@harness/ui-theme";
import { workbenchServices } from "./workbench.fixture.ts";
import { UiWorkspaceManagerService } from "@harness/ui-workspace";
import { ContextMenu } from "@harness/ui-components-base";
import { createApp, defineComponent, h, ref, shallowRef } from "vue";
import { createTestSession, LocalSessionCatalog } from "./local-session-catalog.ts";
import "virtual:uno.css";
import "../src/style.css";

type ReviewMode = "menu" | "pending" | "short";

let mode: ReviewMode = "menu";
const selected = ref("");
const active = shallowRef(false);
const notice = ref("");
const releaseHistory = Promise.withResolvers<void>();

const prompt = UserMessage.create({
  id: "review-prompt",
  content: [TextBlock.create({ text: "Review the generated result." })],
});
const reply = AssistantMessage.create({
  id: "review-reply",
  provider: "fixture",
  model: "fixture",
  content: [TextBlock.create({ text: "Here is the generated result." })],
});
let messages: Message[] = [prompt, reply];
const wakers = new Set<() => void>();
const activeClosers = new Set<() => void>();

function notify(): void {
  for (const wake of [...wakers]) wake();
}

function update(): ChatTranscriptUpdate {
  return ChatTranscriptUpdate.create({
    startIndex: 0,
    messages: messages.map((message, index) => ({ index, message })),
  });
}

const localSessions = new LocalSessionCatalog();

class EmbeddedTransport extends TransportClient {
  override async call(
    path: string,
    { body }: TransportCallOptions = {},
  ): Promise<TransportPayload | void> {
    const parsed = typeof body === "string" ? JSON.parse(body) : body;
    if (localSessions.request(path, parsed)) return;
    if (path === "rpc:workspaceBrowse.readDir") {
      return JSON.stringify({ ok: true, value: { entries: [], truncated: false } });
    }
    if (path === "rpc:workspaceBrowse.setSessionRoots") return;
    if (path === "rpc:chatTranscript.loadMessages") {
      if (mode === "pending") await releaseHistory.promise;
      return JSON.stringify({
        startIndex: 0,
        entries: messages.map((message, index) => ({
          index,
          message: Message.serialize(message),
        })),
        nextBefore: null,
        hasMore: false,
      });
    }
    return;
  }

  override async *stream(route: string, { signal }: TransportCallOptions = {}): AsyncIterable<string> {
    if (route === "stream:chatTranscript.subscribe") {
      // In pending mode the first history read is the only source until it resolves.
      if (mode === "pending") await releaseHistory.promise;
      yield JSON.stringify(ChatTranscriptEvent.serialize(update()));
      while (!signal?.aborted) {
        let wake: (() => void) | undefined;
        await new Promise<void>((resolve) => {
          wake = resolve;
          wakers.add(resolve);
        });
        if (wake) wakers.delete(wake);
        if (signal?.aborted) return;
        yield JSON.stringify(ChatTranscriptEvent.serialize(update()));
      }
      return;
    }
    // Session services use their own state-sync client over the transport; serve the control
    // contract so a pending run renders the stop button.
    if (route === "stream:state-sync:chatControl.active") {
      yield JSON.stringify({ type: "snapshot", snapshot: { value: active.value } });
      let finish!: () => void;
      await new Promise<void>((resolve) => {
        finish = resolve;
        activeClosers.add(resolve);
        signal?.addEventListener("abort", () => resolve(), { once: true });
      });
      activeClosers.delete(finish);
      if (signal?.aborted) return;
      yield JSON.stringify({ type: "frame", frame: { type: "value", value: active.value } });
      return;
    }
    if (route.startsWith("stream:state-sync:chatControl.")) {
      yield JSON.stringify({ type: "snapshot", snapshot: { value: route.endsWith(".notice") ? "" : null } });
    }
    await new Promise<void>((resolve) => signal?.addEventListener("abort", () => resolve(), { once: true }));
  }
}

class EmbeddedStateSync extends StateSyncClientService {
  override use<T extends StateSyncEndpoints>(contract: StateSyncContract<T>): StateSyncClient<T> {
    if (contract.namespace === SessionsStateSyncContract.namespace) {
      return { items: { synced: true, items: localSessions.items } } as unknown as StateSyncClient<T>;
    }
    if (contract.namespace === SessionDigestStateSyncContract.namespace) {
      return { digests: { synced: true, items: localSessions.digests } } as unknown as StateSyncClient<T>;
    }
    if (contract.namespace === ChatControlStateSyncContract.namespace) {
      return { active, notice } as unknown as StateSyncClient<T>;
    }
    return super.use(contract);
  }
}

const scope = Scope.createRoot();
scope.provideAll([
  [TransportClient, EmbeddedTransport],
  RpcClientService,
  StreamClientService,
  [StateSyncClientService, EmbeddedStateSync],
  UiStorageService,
  UiSessionManagerService,
  UiSessionDigestService,
  UiSessionTitleService,
  UiWorkspaceManagerService,
  UiTabsService,
  UiThemeService,
  ...workbenchServices,
  UiNotificationService,
  MarkdownHighlighterService,
  UiAgentPresetService,
  UiModelSelectionService,
  UiChatManagerService,
]);
scope.setup(() => {
  useCoreChatServices();
});

function contributeGeneratedResult(): void {
  const embeddedMenu = new Menu({
    result: () => [
      MenuAction.create({
        id: "inspect",
        label: "Inspect generated result",
        run: () => {
          selected.value = "Generated result inspected";
        },
      }),
    ],
  });
  ChatMessageSlot.use(
    defineComponent({
      props: { message: { type: Object, required: true } },
      setup(_, { slots }) {
        return () => [
          slots.default?.(),
          h("div", { style: "padding:12px 0" }, [
            h(
              ContextMenu,
              { label: "Result actions", groups: embeddedMenu.resolve() },
              {
                default: () =>
                  h("button", { type: "button", class: "text-button" }, "Generated result"),
              },
            ),
            h("p", { role: "status" }, selected.value),
          ]),
        ];
      },
    }),
  );
}

scope.setup(() => {
  if (mode === "menu") contributeGeneratedResult();
});

let sessionId: SessionId | undefined;

export async function mountEmbedded(nextMode: ReviewMode): Promise<void> {
  mode = nextMode;
  active.value = mode === "pending";
  if (mode === "short") {
    messages = [
      UserMessage.create({ id: "short-1", content: [TextBlock.create({ text: "First question" })] }),
      AssistantMessage.create({
        id: "short-2",
        provider: "fixture",
        model: "fixture",
        content: [TextBlock.create({ text: "First answer" })],
      }),
    ];
  }
  await scope.ready();
  const sessions = scope.get(UiSessionManagerService);
  const titles = scope.get(UiSessionTitleService);
  if (sessionId === undefined) {
    sessionId = createTestSession(scope);
    // Transcript services are provided only for non-draft sessions.
    const index = localSessions.items.findIndex((item) => item.id === sessionId);
    if (index === -1) localSessions.items.unshift({ id: sessionId });
    else localSessions.items[index] = { id: sessionId };
    void titles.rename(sessionId, "Review conversation");
  }
  sessions.activeId.value = sessionId;
  createApp({
    setup() {
      provideScope(scope);
      return () => h("main", { style: "height:100dvh;max-width:900px;margin:auto" }, [h(ChatPanel)]);
    },
  }).mount("#app");
}

export async function finishHistory(): Promise<void> {
  releaseHistory.resolve();
  await new Promise((resolve) => setTimeout(resolve, 50));
  active.value = false;
  for (const close of [...activeClosers]) close();
  activeClosers.clear();
  await new Promise((resolve) => setTimeout(resolve, 100));
}

export async function appendPrompts(): Promise<void> {
  messages = [
    ...messages,
    UserMessage.create({
      id: `appended-${String(messages.length)}`,
      content: [TextBlock.create({ text: "Follow-up question" })],
    }),
    AssistantMessage.create({
      id: `appended-${String(messages.length + 1)}`,
      provider: "fixture",
      model: "fixture",
      content: [TextBlock.create({ text: "Follow-up answer" })],
    }),
  ];
  notify();
}
