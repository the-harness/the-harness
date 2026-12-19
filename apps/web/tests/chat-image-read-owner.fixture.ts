import { brand } from "@harness/brand";
import { Scope } from "@harness/di";
import { ImageBlock, TextBlock, UserMessage, type MessageId } from "@harness/llm";
import { RpcClientService } from "@harness/rpc";
import { TransportClient } from "@harness/transport";
import { WebTransportClient, WebTransportConnection } from "@harness/transport-web/client";
import { provideScope } from "@harness/ui-di";
import { UiNotificationService } from "@harness/ui-notifications";
import { createApp, h, ref } from "vue";
import { UserMessageView } from "@harness/chat-transcript/ui";

const scope = Scope.createRoot();
scope.provideAll([
  WebTransportConnection,
  [TransportClient, WebTransportClient],
  RpcClientService,
  UiNotificationService,
]);

const messages = ["first", "second"].map((id) => UserMessage.create({
  id: brand<MessageId>(id),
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
