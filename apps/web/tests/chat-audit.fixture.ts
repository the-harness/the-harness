import { Scope } from "@harness/di";
import { ImageRpcContract } from "@harness/image-storage/contract";
import { ImageBlock, TextBlock, UserMessage } from "@harness/llm";
import { RpcClientService } from "@harness/rpc";
import { TransportClient } from "@harness/transport";
import { WebTransportClient, WebTransportConnection } from "@harness/transport-web/client";
import { UserMessageView } from "@harness/chat-transcript/ui";
import { ImageLightbox } from "@harness/ui-components-base";
import { provideScope } from "@harness/ui-di";
import { MarkdownHighlighterService, MarkdownView } from "@harness/ui-markdown";
import { UiNotificationService } from "@harness/ui-notifications";
import { UiStorageService } from "@harness/ui-storage";
import { UiTabsService } from "@harness/ui-tabs";
import { UiThemeService } from "@harness/ui-theme";
import { workbenchServices } from "./workbench.fixture.ts";
import { createApp, h, onScopeDispose, ref } from "vue";
import "virtual:uno.css";
import "../src/style.css";

export async function mountChatAudit(text: string, images = false): Promise<string[]> {
  const scope = Scope.createRoot();
  scope.provideAll([
    WebTransportConnection, [TransportClient, WebTransportClient], RpcClientService,
    UiStorageService, UiNotificationService, UiTabsService, UiThemeService, ...workbenchServices,
    MarkdownHighlighterService,
  ]);
  await scope.ready();
  const rpc = scope.run(() => scope.get(RpcClientService).use(ImageRpcContract));
  const uploads = images ? await Promise.all([1, 2].map(async width => {
    const canvas = document.createElement("canvas");
    canvas.width = width === 1 ? 160 : 240; canvas.height = 120;
    const context = canvas.getContext("2d")!;
    context.fillStyle = width === 1 ? "#175f9a" : "#99632c";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.fillStyle = "white"; context.font = "20px sans-serif";
    context.fillText(`Image ${width}`, 20, 65);
    const blob = await new Promise<Blob>(resolve => canvas.toBlob(blob => resolve(blob!), "image/png"));
    return rpc.upload({data:new Uint8Array(await blob.arrayBuffer()),mimeType:"image/png",filename:width === 1 ? "first.png" : "second.png"});
  })) : [];
  const message = UserMessage.create({content:[TextBlock.create({text:"Please compare both saved images."}), ...uploads.map(image => ImageBlock.create({fileId:image.id,mimeType:image.mimeType,filename:image.filename}))]});
  createApp({setup() {
    provideScope(scope);
    onScopeDispose(() => scope.dispose());
    return () => h("main", {style:"padding:24px;width:780px;max-width:100%;box-sizing:border-box"}, [
      images ? h(UserMessageView,{message}) : h(MarkdownView,{text}),
    ]);
  }}).mount("#app");
  return uploads.map(image => image.id);
}

export function mountImagePreview(url: string): void {
  createApp({ setup() {
    const index = ref(0);
    return () => h(ImageLightbox, {
      images: [{ url, filename: "architecture.png" }],
      index: index.value,
      onClose: () => { index.value = -1; },
    });
  } }).mount("#app");
}
