import { createApp, h, ref } from "vue";
import type { Scope } from "@harness/di";
import { ImageBlock, UserMessage } from "@harness/llm";
import { RpcClientService } from "@harness/rpc";
import { provideScope } from "@harness/ui-di";
import { UiNotificationService } from "@harness/ui-notifications";
import UserMessageView from "../../../packages/chat-transcript/src/components/UserMessageView.vue";
import { ImageLightbox } from "@harness/ui-components-base";
import "virtual:uno.css";
import "../src/style.css";

function image(width: number, height: number, name: string) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><rect width="100%" height="100%" fill="#195b76"/><rect x="8" y="8" width="${width - 16}" height="${height - 16}" fill="none" stroke="#6be4ff" stroke-width="8"/><path d="M0 0L${width} ${height}M${width} 0L0 ${height}" stroke="#6be4ff" stroke-width="4"/></svg>`;
  return { url: `data:image/svg+xml,${encodeURIComponent(svg)}`, filename: name };
}

const portrait = image(200, 1200, "portrait-image-with-a-very-long-file-name-for-preview-layout.png");
const landscape = image(1600, 400, "landscape.png");
const images = [portrait, landscape];
const index = ref(-1);
const message = UserMessage.create({ content: [
  ImageBlock.create({ url: portrait.url, mimeType: "image/svg+xml", filename: portrait.filename }),
  ImageBlock.create({ url: "/lightbox-pending.png", mimeType: "image/png", filename: "pending.png" }),
] });
const services = new Map<unknown, unknown>([
  [RpcClientService, { use: () => ({ read: () => { throw new Error("Unexpected stored image read"); } }) }],
  [UiNotificationService, { error: () => {} }],
]);
const scope = { get: (id: unknown) => services.get(id) } as Scope;
const messageMode = new URLSearchParams(location.search).get("mode") === "message";

createApp({
  setup() {
    provideScope(scope);
    return () => messageMode ? h(UserMessageView, { message }) : [
      h("button", { type: "button", onClick: () => (index.value = 0) }, "Preview images"),
      h(ImageLightbox, {
        images,
        index: index.value,
        "onUpdate:index": (value: number) => (index.value = value),
        onClose: () => (index.value = -1),
      }),
    ];
  },
}).mount("#app");
