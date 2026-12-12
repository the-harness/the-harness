import { brand } from "@harness/brand";
import type { Scope } from "@harness/di";
import type { SessionId } from "@harness/session-manager/types";
import { ImageBlock, TextBlock } from "@harness/llm";
import { ImageRpcContract } from "@harness/image-storage/contract";
import { RpcClientService } from "@harness/rpc";
import { scopeKey } from "@harness/ui-di";
import { UiNotificationService } from "@harness/ui-notifications";
import { createApp, h, provide, ref, shallowRef } from "vue";
import { UiChatQueueService } from "@harness/chat-queue/ui";
import { ChatComposer, type UiComposerService } from "../../../packages/chat-composer/src/ui/index.ts";
import "virtual:uno.css";
import "../src/style.css";

const pixel = "iVBORw0KGgoAAAANSUhEUgAAADAAAAAwCAIAAADYYG7QAAAAQklEQVR4nO3OQQ0AIAwAsYlDEMrRgAuOR5MK6Jy9vjL5QEhISKgeCAkJCdUDISEhoXogJCQkVA+EhISE6oGQkNBjF3qrstMAadhCAAAAAElFTkSuQmCC";
const draft = shallowRef<readonly (TextBlock | ImageBlock)[]>([]);
let kind = "failed";
let available = false;
let reads = 0;
let finishUpload: (() => void) | undefined;
const composer = {
  draft,
  send: async () => {},
  steer: async () => {},
} as unknown as UiComposerService;
const queues = {
  pending: ref([]),
  queue: ref([]),
  isInputInOptimisticWindow: () => false,
};
const rpc = {
  use(contract: unknown) {
    if (contract !== ImageRpcContract) throw new Error("Unexpected image contract");
    return {
      read: async () => {
        reads++;
        if (!available) {
          if (kind === "failed") throw new Error("Image storage is temporarily unavailable");
          return null;
        }
        return { data: Uint8Array.from(atob(pixel), character => character.charCodeAt(0)), mimeType: "image/png" };
      },
      upload: async () => {
        await new Promise<void>(resolve => { finishUpload = resolve; });
        return { id: "uploaded-image", mimeType: "image/png", filename: "second.png", width: 48, height: 48 };
      },
    };
  },
};
const services = new Map<unknown, unknown>([
  [RpcClientService, rpc],
  [UiNotificationService, { error: () => {} }],
  [UiChatQueueService, queues],
]);
const scope = {
  get: (id: unknown) => services.get(id),
  getOptional: (id: unknown) => services.get(id),
} as Scope;
createApp({
  setup() {
    provide(scopeKey, scope);
    return () => h("main", {
      style: "height:100dvh;display:flex;flex-direction:column;justify-content:flex-end;padding:16px;min-width:0",
    }, h(ChatComposer, { sessionId: brand<SessionId>("image-retry"), composer, chat: { abort: () => {} } as never }));
  },
}).mount("#app");

export function savedImage(failure: "failed" | "missing" | "ready") {
  kind = failure;
  available = failure === "ready";
  const image = ImageBlock.create({ fileId: "saved-image", mimeType: "image/png", filename: "diagram.png" });
  draft.value = [TextBlock.create({ text: "Keep this draft while the image recovers" }), image];
}

export function allowReads() { available = true; }
export function readCount() { return reads; }
export function completeUpload() { finishUpload?.(); }
