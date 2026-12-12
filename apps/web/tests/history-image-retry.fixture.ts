import type { Scope } from "@harness/di";
import { ImageBlock, TextBlock, UserMessage } from "@harness/llm";
import { RpcClientService } from "@harness/rpc";
import { scopeKey } from "@harness/ui-di";
import { UiNotificationService } from "@harness/ui-notifications";
import { createApp, h, provide } from "vue";
import UserMessageView from "../../../packages/chat-transcript/src/components/UserMessageView.vue";
import "virtual:uno.css";
import "../src/style.css";

const message = UserMessage.create({ content: [
  TextBlock.create({ text: "Review the diagram attached to this message" }),
  ImageBlock.create({ url: "/history-image.png", mimeType: "image/png", filename: "diagram.png" }),
] });
const services = new Map<unknown, unknown>([
  [RpcClientService, { use: () => ({}) }],
  [UiNotificationService, { error: () => {} }],
]);
const scope = {
  get: (id: unknown) => services.get(id),
  getOptional: (id: unknown) => services.get(id),
} as Scope;
createApp({
  setup() {
    provide(scopeKey, scope);
    return () => h("main", { style: "max-width:760px;margin:36px auto;padding:16px" }, [
      h(UserMessageView, { message }),
    ]);
  },
}).mount("#app");
