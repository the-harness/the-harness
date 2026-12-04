import { createRootScope } from "@harness/di";
import { ImageBlock, TextBlock, UserMessage } from "@harness/llm";
import { RpcClientService } from "@harness/rpc";
import { Transport, WebTransport, WebTransportConnection } from "@harness/transport";
import { provideScope } from "@harness/ui-di";
import { UiNotificationService } from "@harness/ui-notifications";
import { createApp, h, onScopeDispose, ref } from "vue";
import { UserMessageView } from "@harness/ui-chat-transcript";

createApp({
  setup() {
    const scope = createRootScope();
    scope.provideAll([
      WebTransportConnection,
      [Transport, WebTransport],
      RpcClientService,
      UiNotificationService,
    ]);
    provideScope(scope);
    onScopeDispose(() => scope.dispose());
    const revision = ref(0);
    const image = ImageBlock.create({ fileId: "stored-image", mimeType: "image/png" });
    return () => [
      h("button", { type: "button", onClick: () => revision.value++ }, "Update message"),
      h(UserMessageView, {
        message: UserMessage.create({
          id: "restored-message",
          content: [TextBlock.create({ text: `Restored image message ${revision.value}` }), image, image],
        }),
      }),
    ];
  },
}).mount("#app");
