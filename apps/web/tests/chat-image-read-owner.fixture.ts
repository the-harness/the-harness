import { createRootScope } from "@harness/di";
import { ImageBlock, TextBlock, UserMessage } from "@harness/llm";
import { RpcClientService } from "@harness/rpc";
import { Transport, WebTransport, WebTransportConnection } from "@harness/transport";
import { provideScope } from "@harness/ui-di";
import { UiNotificationService } from "@harness/ui-notifications";
import { createApp, h, ref } from "vue";
import { UserMessageView } from "@harness/ui-chat-transcript";

const scope = createRootScope();
scope.provideAll([
  WebTransportConnection,
  [Transport, WebTransport],
  RpcClientService,
  UiNotificationService,
]);

const messages = ["first", "second"].map((id) => UserMessage.create({
  id,
  content: [TextBlock.create({ text: id }), ImageBlock.create({ fileId: id, mimeType: "image/png" })],
}));

createApp({
  setup() {
    provideScope(scope);
    const showFirst = ref(true);
    return () => [
      h("button", { onClick: () => (showFirst.value = false) }, "Remove first message"),
      ...messages
        .filter((message) => message.id !== "first" || showFirst.value)
        .map((message) => h(UserMessageView, { key: message.id, message })),
    ];
  },
}).mount("#app");
