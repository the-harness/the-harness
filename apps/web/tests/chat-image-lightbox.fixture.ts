import { Scope } from "@harness/di";
import { ImageRpcContract } from "@harness/image-storage/contract";
import { ImageBlock, UserMessage } from "@harness/llm";
import { RpcClientService } from "@harness/rpc";
import { StateSyncClientService } from "@harness/state-sync";
import { StreamClientService } from "@harness/stream";
import { TransportClient } from "@harness/transport";
import { WebTransportClient, WebTransportConnection } from "@harness/transport-web/client";
import { ChatPanel } from "@harness/ui-chat";
import { UiAgentPresetService } from "@harness/agent-preset/ui";
import { UiModelSelectionService } from "@harness/model-selection/ui";
import { UiChatQueueService } from "@harness/chat-queue/ui";
import { UiChatManagerService } from "@harness/ui-chat-manager";
import { provideScope } from "@harness/ui-di";
import { UiNotificationService } from "@harness/ui-notifications";
import { UiSessionsService } from "@harness/ui-sessions";
import { UiStorageService } from "@harness/ui-storage";
import { UiTabsService, UiWorkbenchService } from "@harness/ui-workbench";
import { UiWorkspaceService } from "@harness/ui-workspace";
import { createApp, h } from "vue";
import "virtual:uno.css";
import "../src/style.css";

const scope = Scope.createRoot();
scope.provideAll([
  WebTransportConnection,
  [TransportClient, WebTransportClient],
  RpcClientService,
  StateSyncClientService,
  StreamClientService,
  UiStorageService,
  UiSessionsService,
  UiWorkspaceService,
  UiTabsService,
  UiWorkbenchService,
  UiNotificationService,
  UiAgentPresetService,
  UiModelSelectionService,
  UiChatManagerService,
]);

export async function openChatWithSavedImages() {
  const images = scope.run(() => scope.get(RpcClientService).use(ImageRpcContract));
  const session = scope.get(UiSessionsService).newSession();
  const uploads = await Promise.all(
    [1, 2].map(async (width) => {
      const image = document.createElement("canvas");
      image.width = width;
      image.height = 1;
      const blob = await new Promise<Blob>((resolve) =>
        image.toBlob((result) => resolve(result!), "image/png"),
      );
      return images.upload({
        data: new Uint8Array(await blob.arrayBuffer()),
        mimeType: "image/png",
        filename: `${width}px.png`,
      });
    }),
  );
  const content = uploads.map(({ id, mimeType, filename }) =>
    ImageBlock.create({ fileId: id, mimeType, filename }),
  );
  scope
    .get(UiChatManagerService)
    .scope(session)
    .get(UiChatQueueService)
    .push("queue", [UserMessage.create({ content })]);
  createApp({
    setup() {
      provideScope(scope);
      return () => h(ChatPanel);
    },
  }).mount("#app");
  return uploads.map(({ id }) => id);
}
