import { Scope } from "@harness/di";
import { ImageRpcContract } from "@harness/image-storage/contract";
import { ImageBlock, TextBlock, UserMessage } from "@harness/llm";
import { RpcClientService } from "@harness/rpc";
import { StateSyncClientService } from "@harness/state-sync";
import { StreamClientService } from "@harness/stream";
import { TransportClient } from "@harness/transport";
import { WebTransportClient, WebTransportConnection } from "@harness/transport-web/client";
import { ChatPanel } from "@harness/ui-chat";
import { UiAgentPresetService } from "@harness/agent-preset/ui";
import { UiModelSelectionService } from "@harness/model-selection/ui";
import { ChatQueueRpcContract } from "@harness/chat-queue/contract";
import { UiChatManagerService } from "@harness/ui-chat-manager";
import { useCoreChatServices } from "@harness/ui-chat-workbench/workbench";
import { provideScope } from "@harness/ui-di";
import { UiNotificationService } from "@harness/ui-notifications";
import { UiSessionDigestService } from "@harness/session-digest/ui";
import { UiSessionManagerService } from "@harness/session-manager/ui";
import { UiSessionTitleService } from "@harness/session-title/ui";
import { UiStorageService } from "@harness/ui-storage";
import { UiTabsService } from "@harness/ui-tabs";
import { UiThemeService } from "@harness/ui-theme";
import { workbenchServices } from "./workbench.fixture.ts";
import { UiWorkspaceManagerService } from "@harness/ui-workspace";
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
  UiSessionManagerService,
  UiSessionDigestService,
  UiSessionTitleService,
  UiWorkspaceManagerService,
  UiTabsService,
  UiThemeService,
  ...workbenchServices,
  UiNotificationService,
  UiAgentPresetService,
  UiModelSelectionService,
  UiChatManagerService,
]);
scope.setup(() => {
  useCoreChatServices();
});

export async function openChatWithSavedImages() {
  await scope.ready();
  const sessions = scope.get(UiSessionManagerService);
  const session = sessions.create();
  await sessions.waitCreated(session);
  const chat = scope.get(UiChatManagerService).scope(session);
  await chat.ready();
  const rpc = chat.get(RpcClientService);
  const images = chat.run(() => rpc.use(ImageRpcContract));
  const queue = chat.run(() => rpc.use(ChatQueueRpcContract));
  // The mock keeps this turn running so the image message stays in the queue.
  await queue.push({
    target: "pending",
    messages: [UserMessage.create({ content: [TextBlock.create({ text: "Start" })] })],
  });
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
  await queue.push({ target: "queue", messages: [UserMessage.create({ content })] });
  createApp({
    setup() {
      provideScope(scope);
      return () => h(ChatPanel);
    },
  }).mount("#app");
  return uploads.map(({ id }) => id);
}
