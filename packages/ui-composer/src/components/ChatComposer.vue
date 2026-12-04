<!-- UI reference skill: vscode-ui; revision: 4378eb0b965339a354d357fcb5ae33d2e10bf20e; components: InputBox, Toolbar, Button, List, Tooltip. -->
<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, provide, reactive, ref, useId, watch } from "vue";
import {
  extractText,
  ImageBlock,
  MessageMeta,
  TextBlock,
  UserMessage,
  type ContentBlock,
} from "@harness/llm";
import { TurnGroupField } from "@harness/chat-session/types";
import type { UiChatService } from "@harness/chat-session/ui";
import { ImageRpcContract } from "@harness/image-storage/contract";
import { RpcClientService } from "@harness/rpc";
import { SlashCommandMenu, type UiSlashCommand, type UiSlashCommandsService } from "@harness/slash-commands/ui";
import { useImageSrc } from "@harness/ui-chat-transcript";
import { IconButton, ImageLightbox, type LightboxImageItem } from "@harness/ui-components-base";
import { useOptionalService, useService } from "@harness/ui-di";
import { UiNotificationService } from "@harness/ui-notifications";
import { ChatInputNotificationSlot, TabContext, UiTabsService } from "@harness/ui-workbench";
import {
  getDraftText,
  getPendingImages,
  getPendingText,
  getPendingTurnGroup,
  withDraftText,
  type SyncListTarget,
  type UiComposerService,
} from "../index.ts";
import {
  ChatComposerAboveInputSlot,
  ChatComposerFooterSlot,
  ChatComposerHeaderSlot,
  ChatComposerOverflowKey,
  ChatComposerToolbarLeftSlot,
  ChatComposerToolbarRightSlot,
} from "../slots.ts";

export interface ComposerHistoryNavigator {
  navigateOlder(cursor: number): number | null;
  navigateNewer(cursor: number): number | null;
}

export interface QueueTreeEntry {
  item: UserMessage;
  target: SyncListTarget;
  index: number;
  flatIndex: number;
  depth: 0 | 1;
}

interface ComposerImageItem {
  readonly localId: string;
  readonly previewUrl: string;
  readonly isObjectUrl: boolean;
  readonly filename?: string;
  readonly file?: File;
  status: "uploading" | "ready" | "error";
  error?: string;
  uploaded?: ImageBlock;
}

const props = defineProps<{
  readonly sessionId: string;
  readonly composer: UiComposerService;
  readonly chat: UiChatService;
  readonly isRunning?: boolean;
  readonly slashCommands?: UiSlashCommandsService;
  readonly composerHistory?: ComposerHistoryNavigator;
  readonly hasAboveInput?: boolean;
  readonly menuOpen?: boolean;
}>();

const emit = defineEmits<{
  submit: [];
  "queue-contextmenu": [item: UserMessage, event: MouseEvent | KeyboardEvent];
  "remember-menu-focus": [event: PointerEvent];
}>();

const SUPPORTED_IMAGE_MIME_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);
const TREE_INDENT_PX = 20;

const imageRpc = useService(RpcClientService).use(ImageRpcContract);
const unavailableImages = reactive(new Set<string>());
const imageSrc = useImageSrc(unavailableImages);
const notifications = useService(UiNotificationService);
const tab = useOptionalService(TabContext)?.tab;
const tabs = useOptionalService(UiTabsService);

const pendingInputs = computed(() => props.composer.pendingInputs.value);
const queuedInputs = computed(() => props.composer.queuedInputs.value);
const draftImageBlocks = computed(() =>
  props.composer.draft.value.filter((block): block is ImageBlock => block instanceof ImageBlock),
);

const draftUploads = ref<ComposerImageItem[]>([]);
const restoredDraftImages = computed(() => draftImageBlocks.value.map(toComposerImageItem));
const queueEdit = ref<{
  readonly sessionId: string;
  readonly itemId: string;
  text: string;
  images: ComposerImageItem[];
} | null>(null);
const editingItemId = computed(() => queueEdit.value?.itemId ?? null);

const draft = computed({
  get: () => queueEdit.value?.text ?? getDraftText(props.composer.draft.value),
  set: (value: string) => {
    if (queueEdit.value) queueEdit.value.text = value;
    else props.composer.draft.value = withDraftText(props.composer.draft.value, value);
  },
});

const composerImages = computed(
  () => queueEdit.value?.images ?? [...restoredDraftImages.value, ...draftUploads.value],
);
const attachmentStatusId = useId();
const isDragOverComposer = ref(false);
const allowComposerOverflow = ref(false);
provide(ChatComposerOverflowKey, allowComposerOverflow);
let dragOverDepth = 0;
const lightboxImages = ref<readonly LightboxImageItem[]>([]);
const lightboxIndex = ref(-1);
const upload = ref<HTMLInputElement>();
const composerForm = ref<HTMLFormElement>();
const queueList = ref<HTMLElement>();
const messageInput = ref<HTMLTextAreaElement>();

const isActiveTab = computed(() =>
  !!tab && !!tabs?.groups.value.some((group) => group.isActive && group.activeTabId === tab.tabId),
);
watch(
  [messageInput, isActiveTab],
  ([input, active]) => {
    if (active && input && !input.closest("[inert]")) {
      input.focus({ preventScroll: true });
    }
  },
  { flush: "post" },
);

const dragState = ref<{
  fromFlat: number;
  hoverFlat: number;
  initialDepth: 0 | 1;
  targetDepth: 0 | 1;
  offsetY: number;
  draggedHeight: number;
} | null>(null);

const isSessionRunning = computed(() => Boolean(props.isRunning));
const readyComposerImages = computed<ImageBlock[]>(() =>
  composerImages.value
    .filter(
      (item): item is ComposerImageItem & { uploaded: ImageBlock } =>
        item.status === "ready" && item.uploaded !== undefined,
    )
    .map((item) => item.uploaded),
);

const attachmentStatus = computed(() => {
  if (!queueEdit.value) {
    const stored = draftImageBlocks.value;
    if (stored.some((image) => image.fileId && unavailableImages.has(image.fileId))) {
      return "A saved image is unavailable. Remove it and attach the file again.";
    }
    if (stored.some((image) => !imageSrc(image))) return "Loading saved images…";
  }
  if (composerImages.value.some((item) => item.status === "error")) {
    return "Retry or remove failed images.";
  }
  if (composerImages.value.some((item) => item.status === "uploading")) {
    return "Uploading images…";
  }
  return "";
});

const hasDraftContent = computed(
  () => Boolean(draft.value.trim()) || readyComposerImages.value.length > 0,
);
const stopIsPrimary = computed(
  () =>
    isSessionRunning.value &&
    editingItemId.value === null &&
    !draft.value.trim() &&
    composerImages.value.length === 0,
);

const flatQueueItems = computed<QueueTreeEntry[]>(() => {
  const pending = pendingInputs.value;
  const queued = queuedInputs.value;
  const entries: QueueTreeEntry[] = [];
  for (let index = 0; index < pending.length; index++) {
    const item = pending[index]!;
    if (props.composer.isInputInOptimisticWindow(item.id)) continue;
    entries.push({
      item,
      target: "pending",
      index,
      flatIndex: entries.length,
      depth: entries.length === 0 ? 0 : 1,
    });
  }
  for (let index = 0; index < queued.length; index++) {
    const item = queued[index]!;
    const sameGroupAsPrev =
      index > 0 && getPendingTurnGroup(queued[index - 1]!) === getPendingTurnGroup(item);
    entries.push({
      item,
      target: "queue",
      index,
      flatIndex: entries.length,
      depth: sameGroupAsPrev ? 1 : 0,
    });
  }
  return entries;
});

const totalQueuedCount = computed(() => flatQueueItems.value.length);
const canSend = computed(
  () =>
    !attachmentStatus.value &&
    (hasDraftContent.value || (!isSessionRunning.value && totalQueuedCount.value > 0)),
);
const canSteer = computed(
  () => !attachmentStatus.value && (hasDraftContent.value || queuedInputs.value.length > 0),
);
const sendAction = computed(() => {
  if (isSessionRunning.value || (hasDraftContent.value && queuedInputs.value.length > 0)) {
    return { label: "Queue message", icon: "queue" };
  }
  if (!hasDraftContent.value && totalQueuedCount.value > 0) {
    return { label: "Resume queue", icon: "i-codicon-play" };
  }
  return { label: "Send message", icon: "i-codicon-send" };
});

function toComposerImageItem(image: ImageBlock): ComposerImageItem {
  return {
    localId: `remote:${image.fileId ?? image.url ?? ""}:${crypto.randomUUID()}`,
    previewUrl: "",
    isObjectUrl: false,
    filename: image.filename,
    status: "ready",
    uploaded:
      image instanceof ImageBlock
        ? image
        : ImageBlock.create({
            mimeType: image.mimeType,
            data: image.data || undefined,
            url: image.url || undefined,
            fileId: image.fileId || undefined,
            filename: image.filename || undefined,
            width: image.width,
            height: image.height,
            detail: image.detail,
          }),
  };
}

function revokeComposerImages(items: readonly ComposerImageItem[]) {
  for (const item of items) {
    if (item.isObjectUrl) URL.revokeObjectURL(item.previewUrl);
  }
}

function clearUploads(items: ComposerImageItem[]): void {
  revokeComposerImages(items);
  items.length = 0;
}

function composerPreviewSrc(item: ComposerImageItem): string | undefined {
  return item.previewUrl || (item.uploaded ? imageSrc(item.uploaded) : undefined);
}

function openLightbox(images: readonly LightboxImageItem[], index: number) {
  if (images.length === 0) return;
  lightboxImages.value = images;
  lightboxIndex.value = index;
}

function closeLightbox() {
  lightboxIndex.value = -1;
  lightboxImages.value = [];
}

function openComposerLightbox(index: number) {
  openLightbox(
    composerImages.value.map((item) => ({
      get url() {
        return composerPreviewSrc(item) ?? "";
      },
      filename: item.filename,
    })),
    index,
  );
}

function openImageBlocksLightbox(images: readonly ImageBlock[], index: number) {
  openLightbox(
    images.map((image) => ({
      get url() {
        return imageSrc(image) ?? "";
      },
      filename: image.filename,
    })),
    index,
  );
}

function readImageDimensions(url: string): Promise<{ width: number; height: number } | undefined> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve({ width: img.naturalWidth, height: img.naturalHeight });
    img.onerror = () => resolve(undefined);
    img.src = url;
  });
}

async function uploadComposerImage(item: ComposerImageItem) {
  const edit = queueEdit.value;
  const items = edit?.images ?? draftUploads.value;
  if (!item.file || !items.includes(item)) return;
  item.status = "uploading";
  item.error = undefined;
  try {
    const dimensionsPromise = readImageDimensions(item.previewUrl);
    const uploaded = await imageRpc.upload({
      data: new Uint8Array(await item.file.arrayBuffer()),
      mimeType: item.file.type || "image/png",
      filename: item.file.name || undefined,
    });
    const dims = await dimensionsPromise;
    if (!items.includes(item)) return;
    const image = ImageBlock.create({
      mimeType: uploaded.mimeType,
      fileId: uploaded.id,
      filename: uploaded.filename || undefined,
      width: dims?.width,
      height: dims?.height,
    });
    if (edit) {
      item.uploaded = image;
      item.status = "ready";
    } else {
      unavailableImages.delete(uploaded.id);
      props.composer.draft.value = [...props.composer.draft.value, image];
      items.splice(items.indexOf(item), 1);
      revokeComposerImages([item]);
    }
  } catch (error) {
    if (!items.includes(item)) return;
    item.status = "error";
    item.error = error instanceof Error ? error.message : String(error);
  }
}

function addFiles(files: readonly File[]) {
  const items = queueEdit.value?.images ?? draftUploads.value;
  for (const file of files) {
    if (SUPPORTED_IMAGE_MIME_TYPES.has(file.type.toLowerCase())) {
      const item: ComposerImageItem = reactive({
        localId: crypto.randomUUID(),
        previewUrl: URL.createObjectURL(file),
        isObjectUrl: true,
        filename: file.name || undefined,
        file,
        status: "uploading",
      });
      items.push(item);
      void uploadComposerImage(item);
    } else if (file.name) {
      notifications.error(`Unsupported file type: ${file.name}`);
    }
  }
}

function removeComposerImage(item: ComposerImageItem) {
  const edit = queueEdit.value;
  const index = restoredDraftImages.value.indexOf(item);
  if (!edit && index !== -1) {
    let imageIndex = 0;
    props.composer.draft.value = props.composer.draft.value.filter(
      (block) => !(block instanceof ImageBlock) || imageIndex++ !== index,
    );
    return;
  }
  const items = edit?.images ?? draftUploads.value;
  if (!items.includes(item)) return;
  items.splice(items.indexOf(item), 1);
  revokeComposerImages([item]);
}

function clearQueueEdit(): void {
  const edit = queueEdit.value;
  queueEdit.value = null;
  if (edit) clearUploads(edit.images);
}

function finishEditing(focusComposer = true) {
  if (!queueEdit.value) return;
  clearQueueEdit();
  if (focusComposer) void nextTick(() => messageInput.value?.focus());
}

async function startEditing(item: UserMessage) {
  if (queueEdit.value && attachmentStatus.value) return;
  if (editingItemId.value === item.id) {
    messageInput.value?.focus();
    return;
  }
  clearQueueEdit();
  queueEdit.value = {
    sessionId: props.sessionId,
    itemId: item.id,
    text: getPendingText(item),
    images: getPendingImages(item).map(toComposerImageItem),
  };
  await nextTick();
  messageInput.value?.focus();
}

watch(editingItemId, (id, _, onCleanup) => {
  if (id === null) return;
  const finishOnOutsideClick = (event: MouseEvent) => {
    if (event.button !== 0 || attachmentStatus.value || lightboxIndex.value >= 0 || props.menuOpen) return;
    const target = event.target;
    if (!(target instanceof Node)) return;
    if (composerForm.value?.contains(target)) return;
    if (queueList.value?.querySelector(".pending-item.editing")?.contains(target)) return;
    finishEditing(false);
  };
  window.addEventListener("click", finishOnOutsideClick, true);
  onCleanup(() => window.removeEventListener("click", finishOnOutsideClick, true));
});

function buildComposerContent(text: string): ContentBlock[] {
  const blocks: ContentBlock[] = [];
  if (text.length > 0) blocks.push(TextBlock.create({ text }));
  blocks.push(...readyComposerImages.value);
  return blocks;
}

watch(
  () => {
    const edit = queueEdit.value;
    return [edit, edit?.text, ...(edit ? readyComposerImages.value : [])] as const;
  },
  ([edit], [previousEdit]) => {
    if (!edit || edit !== previousEdit || edit.sessionId !== props.sessionId) return;
    for (const items of [pendingInputs.value, queuedInputs.value]) {
      const idx = items.findIndex((item) => item.id === edit.itemId);
      if (idx !== -1) {
        const currentItem = items[idx]!;
        const updated = UserMessage.create({
          id: currentItem.id,
          meta: new MessageMeta(currentItem.meta),
          content: buildComposerContent(edit.text),
        });
        updated.meta.set(TurnGroupField, getPendingTurnGroup(currentItem));
        items[idx] = updated;
        break;
      }
    }
  },
  { flush: "sync" },
);

watch(
  () => [...pendingInputs.value, ...queuedInputs.value].map((item) => item.id),
  (ids) => {
    const edit = queueEdit.value;
    if (edit && !ids.includes(edit.itemId)) {
      const activeElement = document.activeElement;
      finishEditing(
        Boolean(
          composerForm.value?.contains(activeElement) ||
            queueList.value?.querySelector(".pending-item.editing")?.contains(activeElement),
        ),
      );
    }
  },
);

watch(
  () => props.sessionId,
  () => {
    clearQueueEdit();
    clearUploads(draftUploads.value);
    closeLightbox();
  },
  { flush: "sync" },
);

function onFormSubmit() {
  if (editingItemId.value !== null) {
    if (!attachmentStatus.value) finishEditing();
    return;
  }
  submitComposer();
}

function submitComposer(steered = false) {
  if (!(steered ? canSteer.value : canSend.value)) return;
  const trimmed = draft.value.trimStart();
  if (trimmed.startsWith("/")) {
    const match = trimmed.match(/^\/(\S+)(?:\s+([\s\S]*))?$/);
    if (match) {
      const [, name, args] = match;
      const command = props.slashCommands?.commands.value.find((cmd) => cmd.name === name);
      if (command) {
        void runSlashCommand(command, args?.trim());
        return;
      }
    }
  }
  const content = buildComposerContent(draft.value.trim());
  if (steered) void props.composer.steer(content);
  else void props.composer.send(content);
  clearUploads(draftUploads.value);
  emit("submit");
}

function stop() {
  props.chat.abort();
  messageInput.value?.focus();
}

function sameTurn(a: QueueTreeEntry | undefined, b: QueueTreeEntry | undefined): boolean {
  if (!a || !b || a.target !== b.target) return false;
  if (a.target === "pending") return true;
  return getPendingTurnGroup(a.item) === getPendingTurnGroup(b.item);
}

function getItemDragStyle(flatIndex: number) {
  const active = dragState.value;
  if (!active) return undefined;
  const { fromFlat, hoverFlat, offsetY, draggedHeight } = active;
  if (flatIndex === fromFlat) return { transform: `translate3d(0, ${offsetY}px, 0)` };
  if (fromFlat < hoverFlat && flatIndex > fromFlat && flatIndex <= hoverFlat) {
    return { transform: `translate3d(0, ${-draggedHeight}px, 0)` };
  }
  if (fromFlat > hoverFlat && flatIndex >= hoverFlat && flatIndex < fromFlat) {
    return { transform: `translate3d(0, ${draggedHeight}px, 0)` };
  }
  return undefined;
}

let activeDragCleanup: (() => void) | null = null;

function cancelActiveDrag() {
  activeDragCleanup?.();
  activeDragCleanup = null;
  dragState.value = null;
}

onBeforeUnmount(() => {
  cancelActiveDrag();
  clearQueueEdit();
  clearUploads(draftUploads.value);
});

watch([() => props.sessionId, () => flatQueueItems.value.map((entry) => entry.item.id).join(",")], () => {
  if (dragState.value) cancelActiveDrag();
});

function onGripPointerDown(fromFlat: number, event: PointerEvent) {
  if (event.button !== 0 || dragState.value) return;
  const sessionId = props.sessionId;
  const entries = flatQueueItems.value;
  const source = entries[fromFlat];
  if (!source) return;

  event.preventDefault();
  const gripEl = event.currentTarget as HTMLElement | null;
  const listEl = gripEl?.closest<HTMLElement>(".pending-queue-list");
  if (!listEl) return;

  const itemEls = Array.from(listEl.querySelectorAll<HTMLElement>(".pending-item"));
  if (itemEls.length <= 1 || fromFlat < 0 || fromFlat >= itemEls.length) return;

  const rects = itemEls.map((el) => el.getBoundingClientRect());
  const draggedRect = rects[fromFlat]!;
  const draggedHeight = draggedRect.height;
  const minOffsetY = rects[0]!.top - draggedRect.top;
  const maxOffsetY = rects[rects.length - 1]!.bottom - draggedRect.bottom;
  const startX = event.clientX;
  const startY = event.clientY;
  const pointerId = event.pointerId;
  const initialDepth = source.depth;
  const remaining = entries.filter((_, i) => i !== fromFlat);

  try {
    gripEl?.setPointerCapture(pointerId);
  } catch {
    // Synthetic pointer events in tests may not have an active pointer id.
  }

  dragState.value = {
    fromFlat,
    hoverFlat: fromFlat,
    initialDepth,
    targetDepth: initialDepth,
    offsetY: 0,
    draggedHeight,
  };

  const resolveDepth = (hoverFlat: number, rawDeltaX: number): 0 | 1 => {
    const prev = remaining[hoverFlat - 1];
    const next = remaining[hoverFlat];
    if (!prev) return 0;
    if (sameTurn(prev, next)) return 1;
    const effectiveX = initialDepth * TREE_INDENT_PX + rawDeltaX;
    return effectiveX >= TREE_INDENT_PX / 2 ? 1 : 0;
  };

  const onPointerMove = (moveEvent: PointerEvent) => {
    if (moveEvent.pointerId !== pointerId || props.sessionId !== sessionId) return;
    const active = dragState.value;
    if (!active) return;

    const rawDeltaX = moveEvent.clientX - startX;
    const rawDeltaY = moveEvent.clientY - startY;
    const offsetY = Math.max(minOffsetY, Math.min(maxOffsetY, rawDeltaY));
    const draggedCenterY = draggedRect.top + draggedHeight / 2 + rawDeltaY;

    let hoverFlat = fromFlat;
    if (rawDeltaY < 0) {
      for (let i = 0; i < fromFlat; i++) {
        if (draggedCenterY < rects[i]!.top + rects[i]!.height / 2) {
          hoverFlat = i;
          break;
        }
      }
    } else if (rawDeltaY > 0) {
      for (let i = rects.length - 1; i > fromFlat; i--) {
        if (draggedCenterY > rects[i]!.top + rects[i]!.height / 2) {
          hoverFlat = i;
          break;
        }
      }
    }

    const targetDepth = resolveDepth(hoverFlat, rawDeltaX);
    dragState.value = { ...active, hoverFlat, targetDepth, offsetY };
  };

  const cleanup = () => {
    window.removeEventListener("pointermove", onPointerMove, true);
    window.removeEventListener("pointerup", onPointerEnd, true);
    window.removeEventListener("pointercancel", onPointerEnd, true);
    try {
      gripEl?.releasePointerCapture(pointerId);
    } catch {
      // Ignore when pointer capture was not active.
    }
    if (activeDragCleanup === cleanup) activeDragCleanup = null;
  };

  const onPointerEnd = (endEvent: PointerEvent) => {
    if (endEvent.pointerId !== pointerId) return;
    if (endEvent.type === "pointercancel" || props.sessionId !== sessionId) {
      cancelActiveDrag();
      return;
    }
    cleanup();

    const active = dragState.value;
    if (!active) return;

    const { hoverFlat, targetDepth } = active;
    dragState.value = null;
    if (hoverFlat === fromFlat && targetDepth === initialDepth) return;

    const before = remaining[hoverFlat];
    const move = (toTarget: SyncListTarget, turnGroup?: string) => {
      const sourceItems = source.target === "pending" ? pendingInputs.value : queuedInputs.value;
      const destItems = toTarget === "pending" ? pendingInputs.value : queuedInputs.value;
      const sourceIndex = sourceItems.findIndex((item) => item.id === source.item.id);
      if (sourceIndex === -1) return;
      const [moved] = sourceItems.splice(sourceIndex, 1);
      if (!moved) return;
      let nextItem = moved;
      if (toTarget === "queue" && turnGroup && getPendingTurnGroup(moved) !== turnGroup) {
        nextItem = UserMessage.create({
          id: moved.id,
          meta: new MessageMeta(moved.meta),
          content: [...moved.content],
        });
        nextItem.meta.set(TurnGroupField, turnGroup);
      }
      const insertIndex =
        before?.target === toTarget ? destItems.findIndex((item) => item.id === before.item.id) : -1;
      destItems.splice(insertIndex === -1 ? destItems.length : insertIndex, 0, nextItem);
    };

    const prev = remaining[hoverFlat - 1];
    if (targetDepth === 1 && prev) {
      if (prev.target === "pending") move("pending");
      else move("queue", getPendingTurnGroup(prev.item));
      return;
    }

    if (hoverFlat === 0 && before?.target === "pending") {
      move("pending");
      return;
    }

    move("queue", crypto.randomUUID());
  };

  activeDragCleanup = cleanup;
  window.addEventListener("pointermove", onPointerMove, true);
  window.addEventListener("pointerup", onPointerEnd, true);
  window.addEventListener("pointercancel", onPointerEnd, true);
}

function attach(event: Event) {
  const input = event.target as HTMLInputElement;
  addFiles(Array.from(input.files ?? []));
  input.value = "";
}

function drop(event: DragEvent) {
  dragOverDepth = 0;
  isDragOverComposer.value = false;
  if (event.dataTransfer?.files.length) {
    event.preventDefault();
    addFiles(Array.from(event.dataTransfer.files));
  }
}

function hasFileDrag(event: DragEvent): boolean {
  return Boolean(event.dataTransfer?.types?.includes("Files"));
}

function onComposerDragEnter(event: DragEvent) {
  if (!hasFileDrag(event)) return;
  event.preventDefault();
  dragOverDepth += 1;
  isDragOverComposer.value = true;
}

function onComposerDragOver(event: DragEvent) {
  if (!hasFileDrag(event)) return;
  event.preventDefault();
  isDragOverComposer.value = true;
}

function onComposerDragLeave(event: DragEvent) {
  if (!hasFileDrag(event)) return;
  dragOverDepth = Math.max(0, dragOverDepth - 1);
  if (dragOverDepth === 0) isDragOverComposer.value = false;
}

function onComposerPaste(event: ClipboardEvent) {
  const items = Array.from(event.clipboardData?.items ?? []);
  const imageFiles: File[] = [];
  for (const item of items) {
    if (item.kind === "file" && SUPPORTED_IMAGE_MIME_TYPES.has(item.type.toLowerCase())) {
      const file = item.getAsFile();
      if (file) imageFiles.push(file);
    }
  }
  if (imageFiles.length === 0) return;
  const hasText = Boolean(event.clipboardData?.getData("text/plain"));
  if (!hasText) event.preventDefault();
  addFiles(imageFiles);
}

function applyComposerCaret(caret: number) {
  void nextTick(() => {
    const input = messageInput.value;
    if (!input) return;
    input.focus();
    input.setSelectionRange(caret, caret);
  });
}

function onComposerRecallKey(event: KeyboardEvent): boolean {
  if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return false;
  if (event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return false;
  const input = messageInput.value;
  const history = props.composerHistory;
  if (!input || !history || input.selectionStart !== input.selectionEnd) return false;
  const caret =
    event.key === "ArrowUp"
      ? history.navigateOlder(input.selectionStart)
      : history.navigateNewer(input.selectionStart);
  if (caret === null) return false;
  applyComposerCaret(caret);
  return true;
}

const slashMenuDismissed = ref(false);
const slashActiveIndex = ref(0);

const slashQuery = computed(() => {
  if (editingItemId.value !== null) return null;
  const trimmed = draft.value.trimStart();
  const match = trimmed.match(/^\/(\S*)$/);
  return match ? match[1]! : null;
});

const filteredSlashCommands = computed((): readonly UiSlashCommand[] => {
  const query = slashQuery.value;
  if (query === null || slashMenuDismissed.value) return [];
  const commands = props.slashCommands?.commands.value ?? [];
  if (!query) return commands;
  const q = query.toLowerCase();
  const prefix: UiSlashCommand[] = [];
  const substring: UiSlashCommand[] = [];
  const desc: UiSlashCommand[] = [];
  for (const cmd of commands) {
    const name = cmd.name.toLowerCase();
    if (name.startsWith(q)) prefix.push(cmd);
    else if (name.includes(q)) substring.push(cmd);
    else if (cmd.description.toLowerCase().includes(q)) desc.push(cmd);
  }
  return [...prefix, ...substring, ...desc];
});

watch(draft, () => {
  slashMenuDismissed.value = false;
  slashActiveIndex.value = 0;
});

function applySlashCommand(cmd: UiSlashCommand, submitImmediately: boolean) {
  if (submitImmediately && !cmd.requiresArgs) {
    void runSlashCommand(cmd);
    return;
  }
  draft.value = `/${cmd.name} `;
  slashMenuDismissed.value = true;
  messageInput.value?.focus();
}

async function runSlashCommand(command: UiSlashCommand, args?: string) {
  draft.value = "";
  slashMenuDismissed.value = true;
  try {
    await command.execute(args);
  } catch (error) {
    notifications.error(error instanceof Error ? error.message : `Could not run /${command.name}.`);
    return;
  }
  clearUploads(draftUploads.value);
  emit("submit");
}

function onComposerKeydown(event: KeyboardEvent) {
  if (event.isComposing) return;
  const slashItems = filteredSlashCommands.value;
  if (slashItems.length > 0) {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      slashActiveIndex.value = (slashActiveIndex.value + 1) % slashItems.length;
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      slashActiveIndex.value = (slashActiveIndex.value - 1 + slashItems.length) % slashItems.length;
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      slashMenuDismissed.value = true;
      return;
    }
    if (event.key === "Tab") {
      event.preventDefault();
      const item = slashItems[slashActiveIndex.value];
      if (item) applySlashCommand(item, false);
      return;
    }
    if (event.key === "Enter" && !event.shiftKey && !event.altKey && !event.metaKey && !event.ctrlKey) {
      event.preventDefault();
      const item = slashItems[slashActiveIndex.value];
      if (item) applySlashCommand(item, true);
      return;
    }
  }
  const editing = editingItemId.value !== null;
  if (editing && event.key === "Escape") {
    event.preventDefault();
    onFormSubmit();
    return;
  }
  if (!editing && onComposerRecallKey(event)) {
    event.preventDefault();
    return;
  }
  if (event.key !== "Enter" || event.shiftKey || event.altKey) return;
  const modified = event.metaKey || event.ctrlKey;
  if (modified && editing) return;
  event.preventDefault();
  if (event.repeat) return;
  if (modified) {
    submitComposer(true);
    return;
  }
  onFormSubmit();
}

function reuseMessage(message: UserMessage) {
  if (editingItemId.value !== null) return;
  if (
    (draft.value.trim() || composerImages.value.length) &&
    !window.confirm("Replace the current draft with this prompt?")
  ) {
    return;
  }
  const images = message.content.filter(
    (block): block is ImageBlock =>
      block instanceof ImageBlock && Boolean(block.fileId || block.data || block.url),
  );
  clearUploads(draftUploads.value);
  props.composer.draft.value = withDraftText(images, extractText(message.content));
  void nextTick(() => messageInput.value?.focus());
}

async function removeQueueItem(itemId: string) {
  const entry = flatQueueItems.value.find(({ item }) => item.id === itemId);
  if (!entry) return;
  const items = entry.target === "pending" ? pendingInputs.value : queuedInputs.value;
  const index = items.findIndex((item) => item.id === entry.item.id);
  if (index !== -1) items.splice(index, 1);
  await nextTick();
  if (document.activeElement === document.body) messageInput.value?.focus();
}

function focusInput(options?: { atEnd?: boolean }) {
  const input = messageInput.value;
  if (!input) return;
  input.focus({ preventScroll: options?.atEnd });
  if (options?.atEnd && document.activeElement === input) {
    input.setSelectionRange(input.value.length, input.value.length);
  }
}

defineExpose({
  focus: focusInput,
  addFiles,
  reuseMessage,
  startEditing,
  removeQueueItem,
  flatQueueItems,
  totalQueuedCount,
  editingItemId,
  canEdit: computed(() => editingItemId.value === null || !attachmentStatus.value),
  canReuse: computed(() => editingItemId.value === null),
});
</script>

<template>
  <div class="composer-area">
    <div
      v-if="totalQueuedCount > 0"
      class="pending-queue"
      role="region"
      aria-label="Queued messages"
    >
      <div
        ref="queueList"
        class="pending-queue-list"
        @pointerdown.capture="emit('remember-menu-focus', $event)"
        :class="{ 'is-dragging': dragState !== null }"
      >
        <div
          v-for="entry in flatQueueItems"
          :key="entry.item.id"
          class="pending-item"
          @contextmenu="emit('queue-contextmenu', entry.item, $event)"
          @keydown.capture="emit('queue-contextmenu', entry.item, $event)"
          :class="{
            'is-pending-turn': entry.target === 'pending',
            'is-queued-turn': entry.target === 'queue',
            'is-nested':
              dragState?.fromFlat === entry.flatIndex
                ? dragState.targetDepth === 1
                : entry.depth === 1,
            editing: editingItemId === entry.item.id,
            dragging: dragState?.fromFlat === entry.flatIndex,
            reordering: dragState !== null && dragState.fromFlat !== entry.flatIndex,
          }"
          :style="getItemDragStyle(entry.flatIndex)"
        >
          <span
            class="pending-grip"
            title="Drag to reorder or adjust turn level"
            @pointerdown="onGripPointerDown(entry.flatIndex, $event)"
          >
            <span
              class="pending-grip-default"
              :class="entry.depth === 1 ? 'i-codicon-circle-small-filled' : 'i-codicon-indent'"
            />
            <span class="i-codicon-gripper pending-grip-hover" />
          </span>
          <div class="pending-body">
            <span v-if="getPendingImages(entry.item).length" class="pending-images">
              <button
                v-for="(image, imgIndex) in getPendingImages(entry.item)"
                :key="`${image.fileId ?? image.url}:${imgIndex}`"
                type="button"
                class="pending-image-thumb"
                :title="image.filename ?? 'View image'"
                @click.stop="openImageBlocksLightbox(getPendingImages(entry.item), imgIndex)"
              >
                <img :src="imageSrc(image)" :alt="image.filename ?? 'Queued image'" />
              </button>
            </span>
            <button
              type="button"
              class="pending-message"
              :aria-current="editingItemId === entry.item.id ? 'true' : undefined"
              :disabled="editingItemId !== null && Boolean(attachmentStatus)"
              @click="startEditing(entry.item)"
            >
              <span class="sr-only">
                Edit {{ entry.target === "pending" ? "pending input" : "queued message" }}
                {{ (entry.target === "pending" ? entry.flatIndex : entry.index) + 1 }}:
              </span>
              <span class="pending-text">{{
                getPendingText(entry.item) ||
                (getPendingImages(entry.item).length ? "Image attachment" : "Empty message")
              }}</span>
              <span
                v-if="editingItemId === entry.item.id"
                class="editing-badge"
                aria-hidden="true"
                >Editing</span
              >
            </button>
          </div>
          <div class="pending-item-actions">
            <IconButton
              icon="i-codicon-trash"
              :label="
                entry.target === 'pending'
                  ? `Remove pending input ${entry.flatIndex + 1}`
                  : `Remove queued message ${entry.index + 1}`
              "
              @click="
                (entry.target === 'pending' ? pendingInputs : queuedInputs).splice(entry.index, 1)
              "
            />
          </div>
        </div>
      </div>
    </div>

    <ChatComposerHeaderSlot :session-id="sessionId" />

    <ChatComposerAboveInputSlot :session-id="sessionId" />
    <slot name="above-input" />

    <div class="composer-shell">
      <SlashCommandMenu
        :items="filteredSlashCommands"
        :active-index="slashActiveIndex"
        @select="applySlashCommand($event, true)"
        @hover="slashActiveIndex = $event"
      />
      <form
        ref="composerForm"
        class="composer"
        :class="{
          'with-user-input': hasAboveInput,
          'is-editing-item': editingItemId !== null,
          'is-drag-over': isDragOverComposer,
          'is-preset-moving': allowComposerOverflow,
        }"
        @submit.prevent="onFormSubmit"
        @dragenter="onComposerDragEnter"
        @dragover="onComposerDragOver"
        @dragleave="onComposerDragLeave"
        @drop.stop="drop"
      >
        <div
          v-if="composerImages.length"
          class="composer-images"
          role="list"
          aria-label="Attached images"
        >
          <div
            v-for="(image, index) in composerImages"
            :key="image.localId"
            class="composer-image-item"
            :class="`is-${image.status}`"
            role="listitem"
          >
            <button
              type="button"
              class="composer-image-preview"
              :title="image.error ?? image.filename ?? 'Preview image'"
              @click="openComposerLightbox(index)"
            >
              <img :src="composerPreviewSrc(image)" :alt="image.filename ?? 'Attached image'" />
            </button>
            <div
              v-if="image.status === 'uploading'"
              class="composer-image-overlay"
              aria-label="Uploading"
            >
              <span class="i-codicon-loading composer-image-spinner" />
            </div>
            <button
              v-else-if="image.status === 'error'"
              type="button"
              class="composer-image-retry"
              :title="image.error ? `Retry upload: ${image.error}` : 'Retry upload'"
              aria-label="Retry image upload"
              @click.stop="uploadComposerImage(image)"
            >
              <span class="i-codicon-refresh" />
            </button>
            <button
              type="button"
              class="composer-image-remove"
              :aria-label="`Remove ${image.filename ?? 'image'}`"
              @click.stop="removeComposerImage(image)"
            >
              <span class="i-codicon-close" />
            </button>
          </div>
        </div>
        <p v-if="attachmentStatus" :id="attachmentStatusId" class="attachment-status" role="status">
          {{ attachmentStatus }}
        </p>
        <ChatInputNotificationSlot :session-id="sessionId" />
        <textarea
          ref="messageInput"
          v-model="draft"
          aria-label="Message Harness"
          :aria-describedby="attachmentStatus ? attachmentStatusId : undefined"
          :placeholder="
            editingItemId !== null
              ? 'Edit message…'
              : isSessionRunning
                ? 'Write a follow-up…'
                : 'Message Harness…'
          "
          @keydown="onComposerKeydown"
          @paste="onComposerPaste"
        />
        <div class="composer-toolbar">
          <ChatComposerToolbarLeftSlot :session-id="sessionId" />
          <span class="spacer" />
          <div class="composer-toolbar-right">
            <ChatComposerToolbarRightSlot :session-id="sessionId" />
            <input
              ref="upload"
              class="hidden"
              type="file"
              accept="image/png,image/jpeg,image/gif,image/webp"
              multiple
              @change="attach"
            />
            <IconButton icon="i-codicon-attach" label="Attach images" @click="upload?.click()" />
            <button
              v-if="isSessionRunning"
              class="send-button stop-btn"
              :class="{ 'primary-stop': stopIsPrimary }"
              type="button"
              aria-label="Stop response"
              title="Stop response"
              @click="stop"
            >
              <span class="i-codicon-debug-stop" aria-hidden="true" />
            </button>
            <button
              v-if="editingItemId !== null"
              class="done-edit-button"
              type="submit"
              :disabled="Boolean(attachmentStatus)"
              aria-label="Finish editing"
              title="Finish editing (Enter)"
            >
              Done
            </button>
            <button
              v-else-if="!stopIsPrimary"
              class="send-button primary"
              type="submit"
              :disabled="!canSend"
              :aria-label="sendAction.label"
              :title="`${sendAction.label} (Enter)`"
            >
              <svg
                v-if="sendAction.icon === 'queue'"
                width="1.05em"
                height="1.05em"
                viewBox="0 0 16 16"
                fill="none"
                stroke="currentColor"
                stroke-width="1.1"
                stroke-linecap="round"
                stroke-linejoin="round"
                aria-hidden="true"
              >
                <path
                  d="M2.5 3.1h11m-11 3.8h11M2.5 10.1v1a1.9 1.9 0 0 0 1.9 1.9h8.7m-2.4-2.4 2.4 2.4-2.4 2.4"
                />
              </svg>
              <span v-else :class="sendAction.icon" aria-hidden="true" />
            </button>
          </div>
        </div>
      </form>
    </div>

    <ChatComposerFooterSlot :session-id="sessionId" />

    <ImageLightbox
      :images="lightboxImages"
      :index="lightboxIndex"
      @close="closeLightbox"
      @update:index="lightboxIndex = $event"
    />
  </div>
</template>

<style scoped>
.composer-area {
  display: flex;
  flex-direction: column;
  flex-shrink: 0;
  padding: 0 12px 12px;
  width: 100%;
  max-width: 780px;
  max-height: min(80%, calc(100% - 32px));
  align-self: center;
}
.composer-area > :not(.pending-queue) {
  flex-shrink: 0;
}
.pending-queue {
  display: flex;
  flex-direction: column;
  min-height: 0;
  background: var(--surface);
  border: 1px solid color-mix(in srgb, var(--subtle) 70%, var(--control-border));
  box-shadow: 0 2px 6px var(--shadow);
  border-radius: 6px;
  margin-bottom: 6px;
  overflow: hidden;
}
.pending-queue-list {
  position: relative;
  display: flex;
  flex-direction: column;
  overflow-x: hidden;
  overflow-y: auto;
}
.pending-queue-list.is-dragging {
  cursor: grabbing;
  user-select: none;
}
.pending-item {
  display: flex;
  flex-shrink: 0;
  align-items: center;
  gap: 4px;
  padding: 4px 6px;
  border-bottom: 1px solid color-mix(in srgb, var(--border) 60%, transparent);
  font-size: 12px;
  background: var(--surface);
  transition:
    opacity 200ms cubic-bezier(0.2, 0, 0, 1),
    background-color 120ms ease,
    box-shadow 120ms ease;
}
.pending-item.is-nested {
  padding-left: 26px;
}
.pending-item.reordering {
  transition:
    transform 200ms cubic-bezier(0.2, 0, 0, 1),
    opacity 200ms cubic-bezier(0.2, 0, 0, 1),
    background-color 120ms ease,
    box-shadow 120ms ease;
}
.pending-item + .pending-item:not(.is-nested) {
  border-top: 1px solid var(--control-border);
}
.pending-item:last-child {
  border-bottom-color: transparent;
}
.pending-item:hover {
  background: var(--hover);
}
.pending-item.editing {
  background: var(--selected);
  box-shadow: inset 2px 0 0 var(--accent);
}
.pending-item.dragging {
  position: relative;
  z-index: 2;
  opacity: 0.65;
  background: var(--selected);
  transition:
    padding-left 120ms ease,
    opacity 120ms ease,
    background-color 120ms ease,
    box-shadow 120ms ease;
}
.pending-grip {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  align-self: stretch;
  width: 26px;
  margin: -4px -4px -4px -6px;
  padding: 4px 4px 4px 6px;
  color: var(--subtle);
  cursor: grab;
  touch-action: none;
  user-select: none;
  flex-shrink: 0;
}
.pending-item.is-nested .pending-grip {
  width: 42px;
  margin-left: -26px;
  padding-left: 26px;
  padding-right: 0;
}
.pending-grip-hover {
  display: none;
}
.pending-item:hover .pending-grip-default,
.pending-item.dragging .pending-grip-default {
  display: none;
}
.pending-item:hover .pending-grip-hover,
.pending-item.dragging .pending-grip-hover {
  display: inline-block;
}
.pending-grip:active {
  cursor: grabbing;
}
.pending-body {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 6px;
  text-align: left;
  padding: 2px 4px;
  border-radius: 3px;
}
.pending-message {
  display: flex;
  flex: 1;
  align-items: center;
  gap: 6px;
  min-width: 0;
  align-self: stretch;
  padding: 0;
  border-radius: 3px;
  text-align: left;
}
.pending-text {
  color: var(--strong);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.editing-badge {
  font-size: 10px;
  line-height: 1.2;
  color: var(--accent);
  border: 1px solid var(--selection-border);
  border-radius: 3px;
  padding: 1px 4px;
  flex-shrink: 0;
}
.pending-images {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}
.pending-image-thumb {
  width: 28px;
  height: 28px;
  padding: 0;
  border: 1px solid var(--border);
  border-radius: 4px;
  overflow: hidden;
  background: var(--surface);
  cursor: zoom-in;
  flex-shrink: 0;
}
.pending-image-thumb img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.pending-item-actions {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  flex-shrink: 0;
  opacity: 0;
  pointer-events: none;
  transition: opacity 120ms ease;
}
.pending-item:hover .pending-item-actions,
.pending-item:focus-within .pending-item-actions,
.pending-item.editing .pending-item-actions {
  opacity: 1;
  pointer-events: auto;
}
@media (hover: none), (pointer: coarse) {
  .pending-item-actions {
    opacity: 1;
    pointer-events: auto;
  }
}
.composer-shell {
  position: relative;
}
.composer {
  background: var(--surface);
  border: 1px solid var(--control-border);
  border-radius: 8px;
  overflow: hidden;
}
.composer.is-preset-moving {
  overflow: visible;
}
.composer:focus-within {
  border-color: var(--selection-border);
}
.composer.with-user-input {
  border-start-start-radius: 0;
  border-start-end-radius: 0;
}
.composer.is-editing-item {
  border-color: var(--selection-border);
}
.composer.is-drag-over {
  border-color: var(--accent);
  border-style: dashed;
  background: color-mix(in srgb, var(--accent) 6%, var(--surface));
}
.composer.with-user-input textarea {
  min-height: 40px;
}
.composer textarea {
  display: block;
  width: 100%;
  field-sizing: content;
  height: auto;
  min-height: 60px;
  max-height: min(28cqh, 180px);
  resize: none;
  padding: 8px 10px;
  border: 0;
  outline: none;
  background: transparent;
  font-size: 13px;
  line-height: 1.6;
  border-radius: 0;
}
.attachment-status {
  margin: 4px 10px 0;
  color: var(--muted);
  font-size: 12px;
}
.composer-images {
  display: flex;
  align-items: center;
  gap: 8px;
  overflow-x: auto;
  padding: 8px 10px 2px;
  scrollbar-width: none;
}
.composer-images::-webkit-scrollbar {
  display: none;
}
.composer-image-item {
  position: relative;
  width: 64px;
  height: 64px;
  flex-shrink: 0;
  border-radius: 6px;
  border: 1px solid var(--border);
  background: var(--raised);
  overflow: hidden;
}
.composer-image-item.is-error {
  border-color: var(--danger, #e5484d);
}
.composer-image-preview {
  display: block;
  width: 100%;
  height: 100%;
  padding: 0;
  border: 0;
  background: transparent;
  cursor: zoom-in;
}
.composer-image-preview img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.composer-image-item.is-error .composer-image-preview img {
  opacity: 0.45;
}
.composer-image-overlay,
.composer-image-retry {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(0, 0, 0, 0.38);
  color: #fff;
  border: 0;
}
.composer-image-retry {
  cursor: pointer;
}
.composer-image-spinner {
  animation: composer-spin 1s linear infinite;
}
@keyframes composer-spin {
  to {
    transform: rotate(360deg);
  }
}
.composer-image-remove {
  position: absolute;
  top: 3px;
  right: 3px;
  width: 18px;
  height: 18px;
  padding: 0;
  border: 0;
  border-radius: 999px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: rgba(0, 0, 0, 0.68);
  color: #fff;
  font-size: 11px;
  cursor: pointer;
  opacity: 0;
  transition: opacity 140ms ease;
}
.composer-image-item:hover .composer-image-remove,
.composer-image-item:focus-within .composer-image-remove {
  opacity: 1;
}
@media (hover: none), (pointer: coarse) {
  .composer-image-remove {
    opacity: 1;
  }
}
.composer-toolbar {
  display: flex;
  align-items: center;
  padding: 4px 6px;
}
.composer-toolbar-right {
  display: flex;
  align-items: center;
  flex-shrink: 0;
  gap: 4px;
}
.composer-toolbar > :deep(.menu-trigger) {
  min-width: 0;
}
.spacer {
  flex: 1;
}
.send-button,
.done-edit-button {
  flex: none;
  margin-left: 0;
  transition: background-color 120ms ease;
}
.send-button:disabled,
.done-edit-button:disabled {
  cursor: default;
  opacity: 0.5;
}
.send-button {
  height: 24px;
  width: 24px;
  border-radius: 6px;
  display: grid;
  place-content: center;
  color: var(--fg);
  font-size: 15px;
}
.send-button.primary:not(:disabled) {
  background: var(--button);
  color: #fff;
}
.send-button.primary:not(:disabled):hover {
  background: var(--button-hover);
}
.send-button.stop-btn {
  background: transparent;
  color: var(--red);
}
.send-button.stop-btn:hover,
.send-button.stop-btn.primary-stop {
  background: color-mix(in srgb, var(--red) 12%, transparent);
}
.send-button.stop-btn.primary-stop:hover {
  background: color-mix(in srgb, var(--red) 22%, transparent);
}
.done-edit-button {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 24px;
  padding: 0 8px;
  border-radius: 6px;
  background: var(--button);
  color: #fff;
  font-size: 12px;
}
.done-edit-button:hover {
  background: var(--button-hover);
}
@container (max-width: 480px) {
  .composer-area {
    padding: 0 10px 10px;
  }
  .composer-toolbar :deep(.menu-trigger) {
    font-size: 10px;
  }
}
</style>
