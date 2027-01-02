import { Scope } from "@harness/di";
import { AssistantMessage, ImageBlock, TextBlock, UserMessage } from "@harness/llm";
import { RpcClientService } from "@harness/rpc";
import { TransportClient } from "@harness/transport";
import { WebTransportClient, WebTransportConnection } from "@harness/transport-web/client";
import { AssistantMessageView, UserMessageView } from "@harness/chat-transcript/ui";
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

export async function mountTranscriptNext(kind: string, text: string): Promise<void> {
  const scope = Scope.createRoot();
  scope.provideAll([
    WebTransportConnection, [TransportClient, WebTransportClient], RpcClientService,
    UiStorageService, UiNotificationService, UiTabsService, UiThemeService, ...workbenchServices,
    MarkdownHighlighterService,
  ]);
  await scope.ready();
  createApp({ setup() {
    provideScope(scope);
    onScopeDispose(() => scope.dispose());
    const index = ref(-1);
    const images = [1, 2].map(number => ({ url: `/transcript-image-${number}.svg`, filename: `diagram-${number}.svg` }));
    return () => h("main", { style: "padding:24px;max-width:780px;box-sizing:border-box" }, [
      kind === "response" ? h(AssistantMessageView, { message: AssistantMessage.create({ provider: "fixture", model: "fixture", content: [
        TextBlock.create({ text: "First paragraph." }), TextBlock.create({ text }),
      ] }) })
      : kind === "attachment" ? h(UserMessageView, { message: UserMessage.create({ content: [
        TextBlock.create({ text: "Please review the attached diagram." }),
        ImageBlock.create({ url: "/missing-transcript-image.png", mimeType: "image/png", filename: "architecture.png" }),
      ] }) })
      : kind === "lightbox" ? h("div", [
        h("button", { onClick: () => index.value = 0 }, "Preview diagrams"),
        h(ImageLightbox, { images, index: index.value, "onUpdate:index": (value: number) => index.value = value, onClose: () => index.value = -1 }),
      ])
      : h(MarkdownView, { text }),
    ]);
  } }).mount("#app");
}
