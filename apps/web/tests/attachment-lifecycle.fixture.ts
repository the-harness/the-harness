import { brand } from "@harness/brand";
import type { Scope } from "@harness/di";
import type { SessionId } from "@harness/session-manager/types";
import { ImageBlock, TextBlock, UserMessage } from "@harness/llm";
import { ImageRpcContract } from "@harness/image-storage/contract";
import { RpcClientService } from "@harness/rpc";
import { UiChatQueueService } from "@harness/chat-queue/ui";
import { ChatComposer, type UiComposerService } from "../../../packages/chat-composer/src/ui/index.ts";
import { ImageLightbox } from "@harness/ui-components-base";
import { scopeKey } from "@harness/ui-di";
import { UiNotificationService } from "@harness/ui-notifications";
import { createApp, h, provide, ref, shallowRef } from "vue";
import "virtual:uno.css";
import "../src/style.css";

const pixel = "iVBORw0KGgoAAAANSUhEUgAAADAAAAAwCAIAAADYYG7QAAAAQklEQVR4nO3OQQ0AIAwAsYlDEMrRgAuOR5MK6Jy9vjL5QEhISKgeCAkJCdUDISEhoXogJCQkVA+EhISE6oGQkNBjF3qrstMAadhCAAAAAElFTkSuQmCC";
const dataUrl = `data:image/png;base64,${pixel}`;
const draft = shallowRef<readonly (TextBlock | ImageBlock)[]>([]);
const queuedInputs = ref<UserMessage[]>([]);
const notices = ref<string[]>([]);
const uploadRequests: { filename?: string; mimeType: string }[] = [];
let finishUpload: (() => void) | undefined;
let hold = false;
let holdRead = false;
let finishRead: (() => void) | undefined;
let missingAvailable = false;
let pendingReads = 0;
const composer = { draft, send: async () => {}, steer: async () => {} } as unknown as UiComposerService;
const queues = {
  pending: ref([]),
  queue: queuedInputs,
  isInputInOptimisticWindow: () => false,
};
const rpc = { use(contract: unknown) {
  if (contract !== ImageRpcContract) throw new Error("Unexpected contract");
  return {
    upload: async (input: { filename?: string; mimeType: string }) => {
      uploadRequests.push(input);
      if (hold) await new Promise<void>(resolve => finishUpload = resolve);
      return { id: "stored-image", mimeType: "image/png", filename: input.filename, width: 48, height: 48 };
    },
    read: async ({ id }: { id: string }) => {
      pendingReads++;
      if (holdRead) await new Promise<void>(resolve => finishRead = resolve);
      pendingReads--;
      return id === "missing-image" && !missingAvailable ? null : { data: Uint8Array.from(atob(pixel), c => c.charCodeAt(0)), mimeType: "image/png" };
    },
  };
} };
const services = new Map<unknown, unknown>([
  [RpcClientService, rpc],
  [UiNotificationService, { error: (message: string) => notices.value.push(message) }],
  [UiChatQueueService, queues],
]);
const scope = { get: (id: unknown) => services.get(id), getOptional: (id: unknown) => services.get(id) } as Scope;
const mode = new URLSearchParams(location.search).get("mode");
createApp({ setup() {
  provide(scopeKey, scope);
  const index = ref(-1);
  const images = [{ url: dataUrl, filename: "first.png" }, { url: dataUrl, filename: "second.png" }];
  return () => h("main", { style: "height:100vh;display:flex;flex-direction:column;justify-content:flex-end;padding:16px;container-type:size;min-width:0" }, [
    mode === "lightbox" ? [h("button", { onClick: () => index.value = 0 }, "Preview images"), h(ImageLightbox, { index: index.value, images, "onUpdate:index": (value: number) => index.value = value, onClose: () => index.value = -1 })] : h(ChatComposer, { sessionId: brand<SessionId>("attachments"), composer, chat: { abort: () => {} } as never }),
    h("output", { "aria-label": "Notifications" }, notices.value.join("\n")),
  ]);
} }).mount("#app");

export function holdReads() { holdRead = true; }
export function resolveReads() { finishRead?.(); }
export function readsPending() { return pendingReads > 0; }
export function makeReadAvailable() { missingAvailable = true; }
export function holdUpload() { hold = true; }
export function resolveUpload() { finishUpload?.(); }
export function uploads() { return uploadRequests.map(({ filename, mimeType }) => ({ filename, mimeType })); }
export function savedImage(kind: "missing" | "broken" | "ready", queue = false) {
  const image = ImageBlock.create(kind === "missing" ? { fileId: "missing-image", mimeType: "image/png", filename: "missing.png" } : { url: kind === "broken" ? "/does-not-exist.png" : dataUrl, mimeType: "image/png", filename: `${kind}.png` });
  if (queue) queuedInputs.value.push(UserMessage.create({ content: [image, TextBlock.create({ text: "Review this attachment" })] }));
  else draft.value = [image];
}
