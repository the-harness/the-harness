import { Scope } from "@harness/di";
import { ImageBlock, TextBlock, UserMessage } from "@harness/llm";
import { RpcClientService } from "@harness/rpc";
import { TransportClient } from "@harness/transport";
import { WebTransportClient, WebTransportConnection } from "@harness/transport-web/client";
import { provideScope } from "@harness/ui-di";
import { UiNotificationService } from "@harness/ui-notifications";
import { createApp, h, onScopeDispose, ref } from "vue";
import { UserMessageView } from "@harness/chat-transcript/ui";

createApp({
  setup() {
    const scope = Scope.createRoot();
    scope.provideAll([
      WebTransportConnection,
      [TransportClient, WebTransportClient],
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
