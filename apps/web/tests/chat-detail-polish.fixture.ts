import { brand } from "@harness/brand";
import BrowserToolCall from "../../../packages/browser-tools/src/ui/BrowserToolCall.vue";
import { usePiToolsWorkbench } from "@harness/pi-tools/workbench";
import { ChatPanel } from "@harness/ui-chat";
import { MarkdownCodeBlock, MarkdownHighlighterService, MarkdownView } from "@harness/ui-markdown";
import { Scope } from "@harness/di";
import {
  AssistantMessage,
  ImageBlock,
  LlmChunk,
  mergeStreamChunk,
  Message,
  MessageMeta,
  TextBlock,
  TextDeltaChunk,
  TextStartChunk,
  ThinkingBlock as ThinkingContent,
  ThinkingDeltaChunk,
  ThinkingStartChunk,
  ToolCallBlock,
  ToolCallEndChunk,
  ToolCallStartChunk,
  ToolResultMessage,
  UserMessage,
  type MessageId,
  type ToolCallId,
} from "@harness/llm";
import { RpcClientService } from "@harness/rpc";
import {
  StateSyncClientService,
  type StateSyncClient,
  type StateSyncContract,
  type StateSyncEndpoints,
} from "@harness/state-sync";
import { StreamClientService } from "@harness/stream";
import {
  TransportClient,
  type TransportCallOptions,
  type TransportPayload,
} from "@harness/transport";
import {
  ChatDurationField,
  ChatTimestampField,
  ChatTranscriptEvent,
  ChatTranscriptUpdate,
  type ChatTranscriptEventEntry,
} from "@harness/chat-transcript/types";
import { ActivityRun, ThinkingBlock } from "@harness/chat-transcript/ui";
import { UiAgentPresetService } from "@harness/agent-preset/ui";
import { UiModelSelectionService } from "@harness/model-selection/ui";
import { UiChatManagerService } from "@harness/ui-chat-manager";
import { useCoreChatServices } from "@harness/ui-chat-workbench/workbench";
import { BashToolView, LinesToolView, ReadToolView } from "@harness/ui-components-tools";
import { provideScope } from "@harness/ui-di";
import { UiNotificationService } from "@harness/ui-notifications";
import { UiSessionDigestService } from "@harness/session-digest/ui";
import { SessionsStateSyncContract, UiSessionManagerService } from "@harness/session-manager/ui";
import { UiSessionTitleService } from "@harness/session-title/ui";
import { createTestSession } from "./local-session-catalog.ts";
import { UiStorageService } from "@harness/ui-storage";
import { UiTabsService } from "@harness/ui-tabs";
import { UiThemeService } from "@harness/ui-theme";
import { workbenchServices } from "./workbench.fixture.ts";
import { UiWorkspaceManagerService } from "@harness/ui-workspace";
import { createApp, h, ref } from "vue";
import { LocalSessionCatalog } from "./local-session-catalog.ts";
import "virtual:uno.css";
import "../src/style.css";

let menuHistory = false;
const localSessions = new LocalSessionCatalog();

let history: Message[] = [];
let active = false;
let notice = "";
let run: { readonly index: number; draft?: AssistantMessage } | undefined;
let results: Message[] = [];
const listeners = new Set<(update: ChatTranscriptUpdate) => void>();
const changed = new Set<() => void>();
const notify = () => {
  for (const wake of [...changed]) wake();
};

function setStatus(nextActive: boolean, nextNotice = ""): void {
  active = nextActive;
  notice = nextNotice;
  notify();
}

function publish(startIndex: number, messages: readonly ChatTranscriptEventEntry[]): void {
  const update = ChatTranscriptUpdate.create({ startIndex, messages });
  for (const listener of [...listeners]) listener(update);
}

// The live draft is the committed tail after `history`; tool results commit when the step ends.
function committed(): Message[] {
  const messages = [...history];
  const current = run;
  if (current?.draft) messages[current.index] = current.draft;
  return messages;
}

function currentMessages(): readonly Message[] {
  return menuHistory ? menuMessages() : committed();
}

function publishTail(): void {
  const current = run;
  if (!current?.draft) return;
  publish(current.index, [{ index: current.index, message: current.draft }]);
}

function dropLive(): void {
  const current = run;
  run = undefined;
  results = [];
  if (current) publish(current.index, []);
}

function startRun(init?: () => void): void {
  dropLive();
  run = { index: history.length };
  init?.();
  setStatus(true);
}

function emit(chunk: LlmChunk): void {
  const current = run;
  if (!current) return;
  current.draft = mergeStreamChunk(current.draft, chunk);
  publishTail();
}

function replaceHistory(messages: readonly Message[]): void {
  history = [...messages];
  publish(0, history.map((message, index) => ({ index, message })));
}

// The final reply and its tool results commit together when the step ends.
function finishRun(final: AssistantMessage, stored: readonly Message[]): void {
  const current = run;
  if (!current) return;
  run = undefined;
  history = [...history.slice(0, current.index), final, ...stored];
  publish(current.index, [
    { index: current.index, message: final },
    ...stored.map((message, offset) => ({ index: current.index + 1 + offset, message })),
  ]);
  setStatus(false);
}

async function* transcriptStream(signal?: AbortSignal): AsyncIterable<string> {
  const queue: ChatTranscriptUpdate[] = [];
  let wake: (() => void) | undefined;
  const listener = (update: ChatTranscriptUpdate): void => {
    queue.push(update);
    wake?.();
    wake = undefined;
  };
  const onAbort = (): void => {
    wake?.();
    wake = undefined;
  };
  listeners.add(listener);
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    const messages = currentMessages();
    yield JSON.stringify(
      ChatTranscriptEvent.serialize(
        ChatTranscriptUpdate.create({
          startIndex: 0,
          messages: messages.map((message, index) => ({ index, message })),
        }),
      ),
    );
    while (!signal?.aborted) {
      const update = queue.shift();
      if (update) {
        yield JSON.stringify(ChatTranscriptEvent.serialize(update));
        continue;
      }
      await new Promise<void>((resolve) => {
        wake = resolve;
      });
    }
  } finally {
    signal?.removeEventListener("abort", onAbort);
    listeners.delete(listener);
  }
}

async function* changes(signal?: AbortSignal): AsyncIterable<void> {
  while (!signal?.aborted) {
    await new Promise<void>((resolve) => {
      const wake = () => {
        changed.delete(wake);
        resolve();
      };
      changed.add(wake);
      signal?.addEventListener("abort", wake, { once: true });
    });
    yield;
  }
}

class LocalTransport extends TransportClient {
  override async call(
    path: string,
    options?: TransportCallOptions,
  ): Promise<TransportPayload | void> {
    const body = options?.body;
    const parsed = typeof body === "string" ? JSON.parse(body) : body;
    if (localSessions.request(path, parsed)) return;
    switch (path) {
      case "rpc:workspaceBrowse.readDir":
        return JSON.stringify({ ok: true, value: { entries: [], truncated: false } });
      case "rpc:workspaceBrowse.setSessionRoots":
        return;
      case "rpc:chatTranscript.loadMessages":
        return JSON.stringify({
          startIndex: 0,
          entries: currentMessages().map((message, index) => ({
            index,
            message: Message.serialize(message),
          })),
          nextBefore: null,
          hasMore: false,
        });
      case "rpc:session-status.acknowledge":
        return;
      case "rpc:chatControl.abort":
        stopChatRun();
        return JSON.stringify(true);
      default:
        throw new Error(`Unexpected request: ${path}`);
    }
  }

  override async *stream(
    rawPath: string,
    options?: TransportCallOptions,
  ): AsyncIterable<string> {
    const path = rawPath;
    const signal = options?.signal;
    if (path === "stream:state-sync:chatControl.active") {
      yield JSON.stringify({ type: "snapshot", snapshot: { value: active } });
      for await (const _ of changes(signal)) {
        yield JSON.stringify({ type: "frame", frame: { type: "value", value: active } });
      }
      return;
    }
    if (path === "stream:state-sync:chatControl.notice") {
      yield JSON.stringify({ type: "snapshot", snapshot: { value: notice } });
      for await (const _ of changes(signal)) {
        yield JSON.stringify({ type: "frame", frame: { type: "value", value: notice } });
      }
      return;
    }
    if (path === "stream:chatTranscript.subscribe") {
      yield* transcriptStream(signal);
      return;
    }
    yield JSON.stringify({ type: "snapshot", snapshot: { rev: 0, items: [] } });
  }
}

function menuMessages(): Message[] {
  return [
    UserMessage.create({
      id: brand<MessageId>("prompt"),
      content: [TextBlock.create({ text: "Inspect the menu target." })],
    }),
    AssistantMessage.create({
      id: brand<MessageId>("reply"),
      provider: "fixture",
      model: "fixture",
      content: [
        TextBlock.create({
          text: "```ts\nconst target = 'reply';\n```\n\n[Reference](https://example.com/reference)",
        }),
      ],
    }),
  ];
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
  [TransportClient, LocalTransport],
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
  MarkdownHighlighterService,
]);
scope.setup(() => {
  useCoreChatServices();
});

const running = ref(true);
const openedFiles = ref(0);
const longDetail = "packages/very-long-workspace-directory/components/nested-source-directory/ChatPanel.vue";

export function finishActivity(): void {
  running.value = false;
}

export function mountTools(): void {
  createApp({
    setup() {
      provideScope(scope);
      return () =>
        h("div", { style: "width:320px;padding:16px" }, [
          h("output", { "aria-label": "Opened files" }, String(openedFiles.value)),
          h(ReadToolView, {
            path: "src/example.ts",
            content: "export const ready = true;",
            onOpenFile: () => openedFiles.value++,
          }),
          h(LinesToolView, { label: "Grep", detail: longDetail, content: "Found one match" }),
          h(BashToolView, {
            command: `cat ${longDetail}`,
            output: "Command complete",
            codeBlock: MarkdownCodeBlock,
          }),
          h(
            ActivityRun,
            {
              streaming: running.value,
              duration: "3s",
              items: [
                { id: "tool", kind: "tool", tool: { id: brand<ToolCallId>("tool"), name: "read" } },
              ],
            },
            {
              default: () => h(ReadToolView, { path: "src/active.ts", content: "Active output" }),
            },
          ),
          h(ThinkingBlock, {
            text: "Checking the result",
            streaming: running.value,
            duration: "3s",
          }),
          h(BrowserToolCall, {
            tool: {
              id: brand<ToolCallId>("screenshot"),
              name: "browser_observe",
              args: JSON.stringify({ mode: "screenshot" }),
              output: "Tab: chat-example | URL: https://docs.example.test/ | Size: 1x1",
              images: [
                ImageBlock.create({
                  mimeType: "image/png",
                  data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==",
                }),
              ],
            },
          }),
          h(BrowserToolCall, {
            tool: {
              id: brand<ToolCallId>("screenshot-fallback"),
              name: "browser_observe",
              args: JSON.stringify({ mode: "screenshot" }),
              status: "ok",
              output:
                'Screenshot unavailable. Showing page text and refs (mode=ax).\nTab: chat-example | URL: https://docs.example.test/\n[e1] heading "Receipt"',
            },
          }),
        ]);
    },
  }).mount("#app");
}

export function mountChat(): void {
  scope.setup(() => usePiToolsWorkbench());
  const id = createTestSession(scope);
  // Transcript services are provided only for non-draft sessions; this fixture renders
  // committed history, so its local session is not a draft.
  const index = localSessions.items.findIndex((item) => item.id === id);
  if (index === -1) localSessions.items.unshift({ id });
  else localSessions.items[index] = { id };
  createApp({
    setup() {
      provideScope(scope);
      return () => h(ChatPanel);
    },
  }).mount("#app");
}

const fixtureModel = { provider: "fixture", model: "fixture" };

function emitDelta(kind: "text" | "thinking", delta: string): void {
  const content = run?.draft?.content ?? [];
  let index = content.length - 1;
  const last = content[index];
  if (!(kind === "text" ? last instanceof TextBlock : last instanceof ThinkingContent)) {
    index = content.length;
    emit(kind === "text" ? TextStartChunk.create({ index }) : ThinkingStartChunk.create({ index }));
  }
  emit(
    kind === "text"
      ? TextDeltaChunk.create({ index, delta })
      : ThinkingDeltaChunk.create({ index, delta }),
  );
}

export function waitForAssistant(): void {
  dropLive();
  replaceHistory([
    UserMessage.create({
      id: brand<MessageId>("waiting-prompt"),
      content: [TextBlock.create({ text: "Review this request." })],
    }),
  ]);
  startRun();
}

export function stopChatRun(notice = ""): void {
  dropLive();
  setStatus(false, notice);
}

export function startNextChatTurn(): void {
  dropLive();
  const next = UserMessage.create({ content: [TextBlock.create({ text: "Review the next result." })] });
  const index = history.length;
  history = [...history, next];
  publish(index, [{ index, message: next }]);
  startRun(() => emitDelta("thinking", "Next turn reasoning."));
}

export function populateChat(short = false): void {
  dropLive();
  replaceHistory([
    UserMessage.create({
      id: brand<MessageId>("user"),
      content: [TextBlock.create({ text: "Inspect the tool output." })],
      meta: new MessageMeta().set(ChatTimestampField, Date.now()),
    }),
    AssistantMessage.create({
      id: brand<MessageId>("response"),
      ...fixtureModel,
      content: [
        TextBlock.create({
          text: Array.from({ length: short ? 1 : 35 }, (_, i) => `Result line ${i + 1}`).join(
            "\n\n",
          ),
        }),
      ],
    }),
  ]);
  startRun(() => emitDelta("thinking", "Starting…"));
}

export function growActivity(): void {
  if (!run) startRun();
  emitDelta("thinking", "\nMore streamed reasoning…".repeat(20));
}

export function setThoughtText(text: string): void {
  startRun(() => emitDelta("thinking", text));
}

export function finishChatActivity(): void {
  const content = run?.draft?.content ?? [];
  const meta = new MessageMeta().set(ChatDurationField, 3000);
  finishRun(AssistantMessage.create({ ...fixtureModel, content, meta }), results);
  results = [];
}

export function appendToolAndThought(): void {
  const output = "export const ready = true;\n".repeat(30);
  const index = run?.draft?.content.length ?? 0;
  const readId = brand<ToolCallId>("read");
  emit(ToolCallStartChunk.create({ index, id: readId, name: "read" }));
  emit(
    ToolCallEndChunk.create({
      index,
      block: ToolCallBlock.create({
        id: readId,
        name: "read",
        arguments: JSON.stringify({ path: "src/example.ts" }),
      }),
    }),
  );
  const result = ToolResultMessage.create({
    toolCallId: readId,
    toolName: "read",
    content: [TextBlock.create({ text: output })],
  });
  results.push(result);
  emitDelta("thinking", "Now checking the result.\n".repeat(40));
}

export function appendAssistantMarkdown(text: string): void {
  if (!run) startRun();
  emitDelta("text", text);
}

export function appendAssistantText(): void {
  if (!run) startRun();
  emitDelta("text", "\n\nMore response text.".repeat(20));
}

export function mountMenuChat(): void {
  menuHistory = true;
  mountChat();
}

export function switchMenuConversation(): void {
  menuHistory = false;
  createTestSession(scope);
}

export function mountWideTable(): void {
  createApp({
    setup() {
      provideScope(scope);
      return () => h("div", { class: "transcript", style: "width:1100px;padding:18px" }, [
        h("div", { style: "width:600px;margin:auto" }, [
          h(MarkdownView, {
            text: "| Package | Description | Status | Owner | Updated |\n| --- | --- | --- | --- | --- |\n| ui-chat-transcript | Conversation transcript and tool activity presentation | Ready for review | Harness UI team | December 8, 2026 |",
          }),
        ]),
      ]);
    },
  }).mount("#app");
}
