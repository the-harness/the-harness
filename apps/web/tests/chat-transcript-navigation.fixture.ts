import { brand } from "@harness/brand";
import { Scope } from "@harness/di";
import { AssistantMessage, Message, TextBlock, UserMessage, type MessageId } from "@harness/llm";
import type { SessionId } from "@harness/session-manager/types";
import { RpcClientService } from "@harness/rpc";
import { TransportClient } from "@harness/transport";
import { ChatMessageSlot, ChatTranscript, UiChatTranscriptService } from "@harness/chat-transcript/ui";
import { provideScope } from "@harness/ui-di";
import { UiNotificationService } from "@harness/ui-notifications";
import { UiStorageService } from "@harness/ui-storage";
import { UiTabsService } from "@harness/ui-tabs";
import { UiThemeService } from "@harness/ui-theme";
import { workbenchServices } from "./workbench.fixture.ts";
import { MarkdownHighlighterService } from "@harness/ui-markdown";
import { createApp, defineComponent, h, onScopeDispose, ref, shallowRef } from "vue";
import "virtual:uno.css";
import "../src/style.css";

const messages = shallowRef<readonly Message[]>([]);
const hasMore = ref(false);
let releaseHistory: (() => void) | undefined;
let transcript: InstanceType<typeof ChatTranscript> | undefined;
let nextId = 0;

const prompt = (text: string) => UserMessage.create({ id: brand<MessageId>(`prompt-${nextId++}`), content: [TextBlock.create({ text })] });
const response = (text: string) => AssistantMessage.create({ id: brand<MessageId>(`response-${nextId++}`), provider: "fixture", model: "fixture", content: [TextBlock.create({ text })] });
const service = {
  messages,
  jumpRequest: shallowRef(undefined),
  hasMoreMessages: () => hasMore.value,
  async loadHistory() {},
  async loadOlder() {
    await new Promise<void>((resolve) => { releaseHistory = resolve; });
    const older = Array.from({ length: 10 }, (_, index) => prompt(`Earlier request ${index + 1}\nReview the earlier result.`));
    messages.value = [...older, ...messages.value];
    hasMore.value = false;
    return older.length;
  },
} as unknown as UiChatTranscriptService;

class LocalTransport extends TransportClient {}

export async function mountNavigation(count = 30, history = false, kind = "prompts") {
  const scope = Scope.createRoot();
  scope.provideAll([[TransportClient, LocalTransport], RpcClientService, UiNotificationService, UiStorageService, UiTabsService, UiThemeService, ...workbenchServices, MarkdownHighlighterService]);
  await scope.ready();
  if (kind === "widget") scope.setup(() => ChatMessageSlot.use(defineComponent({
    props: ["message"],
    setup(props, { slots }) {
      return () => [slots.default?.(), props.message === messages.value.at(-1) ? h("div", { style: "padding-top:12px" }, [
        h("textarea", { "aria-label": "Review note", value: "First line\nSecond line" }),
        h("button", { onKeydown: (event: KeyboardEvent) => { if (event.key === "Home") event.preventDefault(); } }, "Custom navigation control"),
        h("div", { tabindex: "0", role: "region", "aria-label": "Nested review", style: "height:100px;overflow:auto;border:1px solid var(--border)" }, Array.from({length:25}, (_, index) => h("p", `Nested result ${index + 1}`))),
      ]) : null];
    },
  })));
  messages.value = kind === "responses"
    ? [prompt("Review both parts."), response("First response to copy."), response("Second response to copy.")]
    : Array.from({ length: count }, (_, index) => prompt(`Request ${index + 1}\nReview the result and continue.`));
  hasMore.value = history;
  createApp({ setup() {
    const viewScope = Object.assign(Object.create(scope), {
      get: (id: unknown) => (id === UiChatTranscriptService ? service : scope.get(id as never)),
      getOptional: (id: unknown) => (id === UiChatTranscriptService ? service : scope.getOptional(id as never)),
    }) as Scope;
    provideScope(viewScope);
    onScopeDispose(() => scope.dispose());
    return () => h("main", { style: "height:100dvh;display:flex;flex-direction:column;max-width:900px;margin:auto" }, [
      h("header", { style: "padding:12px 18px;border-bottom:1px solid var(--border)" }, "Transcript navigation review"),
      h(ChatTranscript, { ref: (value) => { transcript = value as typeof transcript; }, sessionId: brand<SessionId>("navigation") }),
    ]);
  } }).mount("#app");
}

export function appendMessages(count = 1) {
  messages.value = [...messages.value, ...Array.from({ length: count }, () => prompt(`New request ${nextId + 1}\nA new message arrived.`))];
}

export function releaseOlder() { releaseHistory?.(); }
export function latest() { transcript?.scrollToBottom(); }

