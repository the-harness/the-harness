import { brand } from "@harness/brand";
import type { Scope } from "@harness/di";
import type { SessionId } from "@harness/session-manager/types";
import { RpcClientService } from "@harness/rpc";
import { UiNotificationService } from "@harness/ui-notifications";
import { AskUserCard, UserInputInteraction } from "@harness/user-interaction/ui";
import { UiChatQueueService } from "@harness/chat-queue/ui";
import { ChatComposer, type UiComposerService } from "../../../packages/chat-composer/src/ui/index.ts";
import { scopeKey } from "@harness/ui-di";
import { createApp, h, provide, ref, shallowRef } from "vue";
import "virtual:uno.css";
import "../src/style.css";

const resolution = ref("");
const draft = shallowRef([]);
const composer = {
  draft, send: async () => {}, steer: async () => {},
} as unknown as UiComposerService;
const queues = {
  pending: shallowRef([]),
  queue: shallowRef([]),
  isInputInOptimisticWindow: () => false,
};
const request = UserInputInteraction.create({ questions: [{
  id: "choice", question: "Which implementation should be used?",
  options: Array.from({ length: 8 }, (_, index) => ({ label: `Option ${index + 1}` })),
}] });
const services = new Map<unknown, unknown>([
  [RpcClientService, { use: () => ({}) }],
  [UiNotificationService, { error: console.error }],
  [UiChatQueueService, queues],
]);
const scope = { get: (id: unknown) => services.get(id), getOptional: (id: unknown) => services.get(id) } as unknown as Scope;
export function mount() {
  createApp({ setup() {
    provide(scopeKey, scope);
    return () => h("main", [
      h("section", { "aria-label": "Conversation pane", style: "height:220px;width:100%;display:flex;flex-direction:column;container-type:size;overflow:hidden" }, [
        h("div", { style: "flex:1;min-height:0;overflow:auto" }, "Conversation history"),
        h(ChatComposer, { sessionId: brand<SessionId>("first"), composer, chat: { abort: () => {} } as never, hasAboveInput: true }, {
          "above-input": () => h(AskUserCard, { request, resolve: async (result: { status: string }) => { resolution.value = result.status; return true; } }),
        }),
      ]),
      h("output", { "aria-label": "Question resolution" }, resolution.value),
    ]);
  } }).mount("#app");
}
