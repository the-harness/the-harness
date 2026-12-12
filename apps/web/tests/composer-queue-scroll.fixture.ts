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

const queue = shallowRef(shallowReactive(Array.from({ length: 24 }, (_, index) => UserMessage.create({
  id: `queue-${index + 1}`,
  content: [TextBlock.create({ text: `Follow-up ${String(index + 1).padStart(2, "0")}` })],
}))));
const composer = {
  draft: ref([]),
} as unknown as UiComposerService;
const queues = {
  pending: ref([]),
  queue,
  isInputInOptimisticWindow: () => false,
  remove: (_t: unknown, id: string) => {
    const idx = queue.value.findIndex((item) => item.id === id);
    if (idx !== -1) queue.value.splice(idx, 1);
  },
  move: (_f: unknown, _t: unknown, ids: readonly string[], beforeId: string | null) => {
    const idx = queue.value.findIndex((item) => item.id === ids[0]);
    if (idx === -1) return;
    const [moved] = queue.value.splice(idx, 1);
    const targetIdx = beforeId ? queue.value.findIndex((item) => item.id === beforeId) : -1;
    queue.value.splice(targetIdx === -1 ? queue.value.length : targetIdx, 0, moved!);
  },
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
      h("h1", { style: "font-size:14px" }, "Harness · Queued follow-ups"),
      h("div", { style: "flex:1;min-height:0" }),
      h(ChatComposer, { sessionId: brand<SessionId>("queue-scroll"), composer, chat: {} as never }),
    ]);
  },
}).mount("#app");

export function queueOrder() { return queue.value.map(({ id }) => id); }
