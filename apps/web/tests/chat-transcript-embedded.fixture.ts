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
import { TransportClient } from "@harness/transport";
import { ChatPanel } from "@harness/ui-chat";
import { UiChatManagerService } from "@harness/ui-chat-manager";
import { ChatMessageSlot, UiChatTranscriptService } from "@harness/chat-transcript/ui";
import { ContextMenu } from "@harness/ui-components-base";
import { provideScope } from "@harness/ui-di";
import { MarkdownHighlighterService } from "@harness/ui-markdown";
import { Menu, MenuAction } from "@harness/ui-menu";
import { UiNotificationService } from "@harness/ui-notifications";
import { UiSessionsService } from "@harness/ui-sessions";
import { UiStorageService } from "@harness/ui-storage";
import { UiTabsService, UiWorkbenchService } from "@harness/ui-workbench";
import { createApp, defineComponent, h, onScopeDispose, ref, shallowRef } from "vue";
import "virtual:uno.css";
import "../src/style.css";

type ReviewMode = "menu" | "pending" | "short";
let mode: ReviewMode = "menu";
let releaseHistory: (() => void) | undefined;
const status = ref<{ runId: string | null; before: number; notice: string }>({
  runId: "active-run", before: 0, notice: "",
});
const running = ref(false);
const selected = ref("");
const prompt = UserMessage.create({
  id: "review-prompt",
  content: [TextBlock.create({ text: "Review the generated result." })],
});
const transcriptMessages = shallowRef([prompt]);

class LocalTransport extends TransportClient {
  override async call(route: string) {
    if (route !== "rpc:chatTranscript.loadMessages") return;
    await new Promise<void>((resolve) => { releaseHistory = resolve; });
    return JSON.stringify({ messages: [], hasMore: false, nextBefore: null });
  }

  override async *stream() {}
}

class LocalStateSync extends StateSyncClientService {
  override use<T extends StateSyncEndpoints>(contract: StateSyncContract<T>): StateSyncClient<T> {
    if (contract.namespace === "chat") return { status } as unknown as StateSyncClient<T>;
    return super.use(contract);
  }
}

export async function mountEmbedded(nextMode: ReviewMode) {
  mode = nextMode;
  running.value = mode === "pending";
  const scope = Scope.createRoot();
  scope.provideAll([
    [TransportClient, LocalTransport],
    RpcClientService,
    StreamClientService,
    [StateSyncClientService, LocalStateSync],
    UiChatTranscriptService,
    UiNotificationService,
    UiStorageService,
    UiTabsService,
    UiWorkbenchService,
    MarkdownHighlighterService,
  ]);
  await scope.ready();
  const transcript = mode === "pending" ? scope.get(UiChatTranscriptService) : {
    messages: transcriptMessages,
    liveToolOutputs: ref(new Map()),
    isRunning: ref(false),
    hasMoreMessages: () => false,
    isStreaming: () => false,
    isActiveMessage: () => false,
  };
  const current = { id: "review", title: "Review conversation" };
  const composer = {
    draft: shallowRef([]),
  };
  const queues = {
    pending: ref([]),
    queue: ref([]),
    isInputInOptimisticWindow: () => false,
  };
  const overrides = new Map<unknown, unknown>([
    [UiSessionsService, { current: ref(current), sessions: ref([current]) }],
    [UiChatManagerService, {
      get: () => ({ notice: ref(""), abort() {} }),
      transcript: () => transcript,
      composer: () => composer,
      queues: () => queues,
      slashCommands: () => undefined,
      composerHistory: () => undefined,
      isRunning: () => running.value,
    }],
  ]);
  const viewScope = {
    get: (id: unknown) => overrides.get(id) ?? scope.get(id as never),
    getOptional: (id: unknown) => overrides.get(id) ?? scope.getOptional(id as never),
  } as Scope;
  const embeddedMenu = new Menu({
    result: () => [new MenuAction({
      id: "inspect",
      label: "Inspect generated result",
      run: () => { selected.value = "Generated result inspected"; },
    })],
  });
  if (mode === "menu") scope.setup(() => ChatMessageSlot.use(defineComponent({
    setup(_, { slots }) {
      return () => [slots.default?.(), h("div", { style: "padding:12px 0" }, [
        h(ContextMenu, { label: "Result actions", groups: embeddedMenu.resolve() }, {
          default: () => h("button", { type: "button", class: "text-button" }, "Generated result"),
        }),
        h("p", { role: "status" }, selected.value),
      ])];
    },
  })));
  createApp({
    setup() {
      provideScope(viewScope);
      onScopeDispose(() => scope.dispose());
      return () => h("main", { style: "height:100dvh;max-width:900px;margin:auto" }, [
        h(ChatPanel, { sessionId: "review" }),
      ]);
    },
  }).mount("#app");
}

export function finishHistory() {
  running.value = false;
  status.value = { runId: null, before: 0, notice: "" };
  releaseHistory?.();
}

export function appendPrompts() {
  transcriptMessages.value = [prompt, ...Array.from({ length: 40 }, (_, index) =>
    UserMessage.create({
      id: `later-prompt-${index}`,
      content: [TextBlock.create({ text: `Later prompt ${index + 1}` })],
    }),
  )];
}
