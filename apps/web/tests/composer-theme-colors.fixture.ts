import { brand } from "@harness/brand";
import type { Scope } from "@harness/di";
import type { SessionId } from "@harness/session-manager/types";
import { TextBlock, UserMessage } from "@harness/llm";
import { RpcClientService } from "@harness/rpc";
import { UiChatQueueService } from "@harness/chat-queue/ui";
import { ChatComposer, type UiComposerService } from "../../../packages/chat-composer/src/ui/index.ts";
import { scopeKey } from "@harness/ui-di";
import { UiNotificationService } from "@harness/ui-notifications";
import { createApp, h, provide, ref, shallowReactive, shallowRef } from "vue";
import "virtual:uno.css";
import "../src/style.css";

const queue = shallowRef(shallowReactive([UserMessage.create({
  id: "queued-review",
  content: [TextBlock.create({ text: "Review the queued request" })],
})]));
const composer = {
  draft: shallowRef([TextBlock.create({ text: "Ready to send" })]),
} as unknown as UiComposerService;
const queues = {
  pending: ref([]),
  queue,
  isInputInOptimisticWindow: () => false,
};
const services = new Map<unknown, unknown>([
  [RpcClientService, { use: () => ({}) }],
  [UiNotificationService, { error: () => {} }],
  [UiChatQueueService, queues],
]);
const scope = { get: (id: unknown) => services.get(id), getOptional: (id: unknown) => services.get(id) } as Scope;

createApp({
  setup() {
    provide(scopeKey, scope);
    return () => h("main", { style: "height:100vh;display:flex;flex-direction:column;container-type:size;padding:20px" }, [
      h("h1", { style: "font-size:14px" }, "Harness · Queued request review"),
      h("div", { style: "flex:1;min-height:0" }),
      h(ChatComposer, { sessionId: brand<SessionId>("composer-theme"), composer, chat: {} as never }),
    ]);
  },
}).mount("#app");
