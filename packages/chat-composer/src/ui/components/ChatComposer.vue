<!-- UI reference skill: vscode-ui; revision: 4378eb0b965339a354d357fcb5ae33d2e10bf20e; components: InputBox, Toolbar, Button, List, Tooltip. Adaptation: Preserve native text, IME, and focus boundaries in the chat composer. -->
<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, provide, reactive, ref, useId, watch } from "vue";
import { ImageBlock, MessageMeta, UserMessage, type MessageId } from "@harness/llm";
import {
  ChatQueueList,
  getPendingImages,
  getPendingText,
  UiChatQueueService,
} from "@harness/chat-queue/ui";
import { UiChatControlService } from "@harness/chat-control/ui";
import { ImageRpcContract } from "@harness/image-storage/contract";
import { RpcClientService } from "@harness/rpc";
import type { SessionId } from "@harness/session-manager/types";
import { SlashCommandMenu, UiSlashCommandsService, type UiSlashCommand } from "@harness/slash-commands/ui";
import { filterSlashCommands } from "../slashFilter.ts";
import { useImageSrc } from "@harness/chat-transcript/ui";
import { IconButton, ImageLightbox, type LightboxImageItem } from "@harness/ui-components-base";
import { useOptionalService, useScope, useService } from "@harness/ui-di";
import { formatKeybinding } from "@harness/ui-keybindings";
import { UiNotificationService } from "@harness/ui-notifications";
import { TabContext, UiTabsService } from "@harness/ui-tabs";
import {
  getDraftText,
  UiComposerService,
  withDraftText,
} from "../index.ts";
import {
  ChatComposerAboveInputSlot,
  ChatComposerContextKey,
  ChatComposerFooterSlot,
  ChatComposerHeaderSlot,
  ChatComposerOverflowKey,
  ChatComposerToolbarLeftSlot,
  ChatComposerToolbarRightSlot,
  ChatInputNotificationSlot,
} from "../slots.ts";

export interface ComposerHistoryNavigator {
  navigateOlder(cursor: number): number | null;
  navigateNewer(cursor: number): number | null;
}

interface ComposerImageItem {
  readonly localId: string;
  readonly order: number;
  readonly previewUrl: string;
  readonly isObjectUrl: boolean;
  readonly filename?: string;
  readonly file?: File;
  status: "uploading" | "ready" | "error";
  error?: string;
  uploaded?: ImageBlock;
}

const props = defineProps<{
  readonly sessionId: SessionId;
  readonly isActive?: boolean;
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

const imageRpc = useService(RpcClientService).use(ImageRpcContract);
const unavailableImages = reactive(new Set<string>());
const failedImageUrls = reactive(new Set<string>());
const imageSrc = useImageSrc(unavailableImages);
const notifications = useService(UiNotificationService);
const tab = useOptionalService(TabContext)?.tab;
const tabs = useOptionalService(UiTabsService);
const diScope = useScope();
const composer = useService(UiComposerService);
const isOptimistic = (id: MessageId) => composer.isInputInOptimisticWindow(id);
// Provided only once the session leaves draft.
const chatControl = computed(() => diScope.getOptional(UiChatControlService));
const chatQueues = computed(() => diScope.getOptional(UiChatQueueService));
const slashCommands = computed(() => diScope.getOptional(UiSlashCommandsService));

const draftImageBlocks = computed(() =>
  composer.draft.value.filter((block): block is ImageBlock => block instanceof ImageBlock),
);

const draftUploads = ref<ComposerImageItem[]>([]);
const imageItems = new WeakMap<ImageBlock, ComposerImageItem>();
let imageOrder = 0;
const restoredDraftImages = computed(() => draftImageBlocks.value.map(toComposerImageItem));
const queueEdit = ref<{
  readonly sessionId: SessionId;
  readonly itemId: MessageId;
  text: string;
  images: ComposerImageItem[];
} | null>(null);
const editingItemId = computed(() => queueEdit.value?.itemId ?? null);

const draft = computed({
  get: () => queueEdit.value?.text ?? getDraftText(composer.draft.value),
  set: (value: string) => {
    if (queueEdit.value) queueEdit.value.text = value;
    else composer.draft.value = withDraftText(composer.draft.value, value);
  },
});

const composerImages = computed(() => {
  if (queueEdit.value) return queueEdit.value.images;
  const images = [...restoredDraftImages.value];
  for (const upload of draftUploads.value) {
    const index = images.findIndex((image) => image.order > upload.order);
    images.splice(index === -1 ? images.length : index, 0, upload);
  }
  return images;
});
const attachmentStatusId = useId();
const slashMenuId = useId();
const isDragOverComposer = ref(false);
const allowComposerOverflow = ref(false);
provide(ChatComposerOverflowKey, allowComposerOverflow);
let dragOverDepth = 0;
const lightboxImages = ref<readonly LightboxImageItem[]>([]);
const lightboxIndex = ref(-1);
const upload = ref<HTMLInputElement>();
const composerForm = ref<HTMLFormElement>();
const queueListRef = ref<InstanceType<typeof ChatQueueList>>();
const queueList = computed(() => queueListRef.value?.queueList);
const messageInput = ref<HTMLTextAreaElement>();
const isComposing = ref(false);

const isActiveTab = computed(() =>
  props.isActive ??
  (!!tab && !!tabs?.groups.value.some((group) => group.isActive && group.activeTabId === tab.tabId)),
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

const isSessionRunning = computed(() => Boolean(chatControl.value?.isRunning.value));
const readyComposerImages = computed<ImageBlock[]>(() =>
  composerImages.value
    .filter(
      (item): item is ComposerImageItem & { uploaded: ImageBlock } =>
        item.status === "ready" && item.uploaded !== undefined,
    )
    .map((item) => item.uploaded),
);

const attachmentStatus = computed(() => {
  const stored = composerImages.value.flatMap((item) => item.uploaded ? [item.uploaded] : []);
  if (stored.some((image) => image.fileId && unavailableImages.has(image.fileId))) {
    return "A saved image is unavailable. Retry loading it or remove it and attach the file again.";
  }
  if (stored.some((image) => {
    const url = imageSrc(image);
    return url && failedImageUrls.has(url);
  })) {
    return "An attached image could not be loaded. Remove it and attach the file again.";
  }
  if (stored.some((image) => !imageSrc(image))) return "Loading saved images…";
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
provide(ChatComposerContextKey, {
  inputEl: messageInput,
  isEditingQueue: computed(() => editingItemId.value !== null),
  isComposing,
  attachmentStatus,
  hasDraftContent,
  focusInput,
});
watch(
  () => composer.focusRequest.value,
  (request) => {
    if (!request) return;
    void nextTick(() => focusInput({ atEnd: request.atEnd }));
  },
);
const stopIsPrimary = computed(
  () =>
    isSessionRunning.value &&
    editingItemId.value === null &&
    !draft.value.trim() &&
    composerImages.value.length === 0,
);

const flatQueueItems = computed(() => queueListRef.value?.flatQueueItems ?? []);
const totalQueuedCount = computed(() => flatQueueItems.value.length);
const hasQueuedTurns = computed(() => Boolean(chatQueues.value?.queue.value.length));
const editingEntry = computed(() => {
  const id = editingItemId.value;
  if (id !== null) return flatQueueItems.value.find(({ item }) => item.id === id);
});
const canSend = computed(
  () =>
    !attachmentStatus.value &&
    (hasDraftContent.value || (!isSessionRunning.value && totalQueuedCount.value > 0)),
);
const canSteer = computed(
  () =>
    !attachmentStatus.value &&
    (hasDraftContent.value || (editingItemId.value === null && hasQueuedTurns.value)),
);
const willQueue = computed(
  () => isSessionRunning.value || (hasDraftContent.value && hasQueuedTurns.value),
);
const sendAction = computed(() => {
  if (willQueue.value) return { label: "Queue message", icon: "queue" };
  if (!hasDraftContent.value && totalQueuedCount.value > 0) {
    return { label: "Resume queue", icon: "i-codicon-play" };
  }
  return { label: "Send message", icon: "i-codicon-send" };
});

const steerShortcut = formatKeybinding("mod+enter");
const editShortcut = formatKeybinding("alt+up");
const queueHint = computed(() => {
  if (editingItemId.value !== null || hasDraftContent.value || !totalQueuedCount.value) return;
  const edit = `Edit last message (${editShortcut})`;
  return isSessionRunning.value && hasQueuedTurns.value
    ? `Steer first turn (${steerShortcut}) · ${edit}`
    : edit;
});

const steerAction = computed(() => {
  if (editingItemId.value !== null) {
    return isSessionRunning.value && editingEntry.value?.target === "queue" ? "Steer turn" : undefined;
  }
  if (!hasDraftContent.value || !willQueue.value || draftCommand.value) return;
  return isSessionRunning.value ? "Steer" : "Send now";
});

function revealLatest(target: "pending" | "queue") {
  void nextTick(() => {
    const row = flatQueueItems.value.findLast((entry) => entry.target === target);
    if (row) queueList.value?.children[row.flatIndex]?.scrollIntoView({ block: "nearest" });
  });
}

function steer(id?: MessageId) {
  if (isComposing.value || !canSteer.value) return;
  if (id === undefined && editingItemId.value === null) return submitComposer(true);
  const entry = id === undefined
    ? editingEntry.value
    : flatQueueItems.value.find(({ item }) => item.id === id);
  if (entry?.target !== "queue" || !isSessionRunning.value) return;
  finishEditing(false);
  chatQueues.value?.steerQueued(entry.index);
  revealLatest("pending");
  focusInput();
}

function toComposerImageItem(image: ImageBlock): ComposerImageItem {
  const cached = imageItems.get(image);
  if (cached) return cached;
  const item: ComposerImageItem = {
    localId: `remote:${image.fileId ?? image.url ?? ""}:${crypto.randomUUID()}`,
    order: imageOrder++,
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
  imageItems.set(image, item);
  return item;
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

async function retryComposerPreview(item: ComposerImageItem, event: MouseEvent) {
  const preview = (event.currentTarget as HTMLElement).parentElement
    ?.querySelector<HTMLButtonElement>(".composer-image-preview");
  const id = item.uploaded?.fileId;
  if (id) unavailableImages.delete(id);
  await nextTick();
  preview?.focus({ preventScroll: true });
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
        const current = composerImages.value.find((image) => image.localId === item.localId) ?? item;
        return composerPreviewSrc(current) ?? "";
      },
      get unavailable() {
        const current = composerImages.value.find((image) => image.localId === item.localId) ?? item;
        return composerImageUnavailable(current);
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
      get unavailable() {
        return imageUnavailable(image);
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
      mimeType: imageMimeType(item.file) ?? "image/png",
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
      imageItems.set(image, { ...toComposerImageItem(image), localId: item.localId, order: item.order });
      const draft = [...composer.draft.value];
      const index = draft.findIndex(
        (block) => block instanceof ImageBlock && toComposerImageItem(block).order > item.order,
      );
      draft.splice(index === -1 ? draft.length : index, 0, image);
      composer.draft.value = draft;
      items.splice(items.indexOf(item), 1);
      revokeComposerImages([item]);
    }
  } catch (error) {
    if (!items.includes(item)) return;
    item.status = "error";
    item.error = error instanceof Error ? error.message : String(error);
  }
}

function imageMimeType(file: File): string | undefined {
  const type = file.type.toLowerCase();
  if (SUPPORTED_IMAGE_MIME_TYPES.has(type)) return type;
  if (type) return undefined;
  const extension = file.name.split(".").pop()?.toLowerCase();
  const extensions: Record<string, string> = {
    png: "image/png",
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    gif: "image/gif",
    webp: "image/webp",
  };
  return extensions[extension ?? ""];
}

function imageUnavailable(image: ImageBlock): boolean {
  const src = imageSrc(image);
  return Boolean((image.fileId && unavailableImages.has(image.fileId)) || (src && failedImageUrls.has(src)));
}

function composerImageUnavailable(item: ComposerImageItem): boolean {
  const src = composerPreviewSrc(item);
  return Boolean((item.uploaded && imageUnavailable(item.uploaded)) || (src && failedImageUrls.has(src)));
}

function retrySavedImage(image: ImageBlock) {
  const src = imageSrc(image);
  if (src) failedImageUrls.delete(src);
  if (image.fileId) unavailableImages.delete(image.fileId);
}

function addFiles(files: readonly File[]) {
  let accepted = false;
  const items = queueEdit.value?.images ?? draftUploads.value;
  for (const file of files) {
    if (imageMimeType(file)) {
      accepted = true;
      const item: ComposerImageItem = reactive({
        localId: crypto.randomUUID(),
        order: imageOrder++,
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
  if (accepted) void nextTick(() => focusInput());
}

function removeComposerImage(item: ComposerImageItem) {
  void nextTick(() => messageInput.value?.focus());
  const edit = queueEdit.value;
  const index = restoredDraftImages.value.indexOf(item);
  if (!edit && index !== -1) {
    let imageIndex = 0;
    composer.draft.value = composer.draft.value.filter(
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
  queueList.value?.querySelector(".pending-item.editing")?.scrollIntoView({ block: "nearest" });
  messageInput.value?.focus();
}

function isEditingTarget(node: Node | null) {
  return Boolean(
    composerForm.value?.contains(node) ||
    queueList.value?.querySelector(".pending-item.editing")?.contains(node),
  );
}

watch(editingItemId, (id, _, onCleanup) => {
  if (id === null) return;
  const finishOnOutsideClick = (event: MouseEvent) => {
    if (event.button !== 0 || attachmentStatus.value || lightboxIndex.value >= 0 || props.menuOpen) return;
    if (event.target instanceof Node && !isEditingTarget(event.target)) finishEditing(false);
  };
  window.addEventListener("click", finishOnOutsideClick, true);
  onCleanup(() => window.removeEventListener("click", finishOnOutsideClick, true));
});

watch(
  () => {
    const edit = queueEdit.value;
    return [edit, edit?.text, ...(edit ? readyComposerImages.value : [])] as const;
  },
  ([edit], [previousEdit]) => {
    if (!edit || edit !== previousEdit || edit.sessionId !== props.sessionId) return;
    const entry = editingEntry.value;
    if (!entry) return;
    const { item, target } = entry;
    const updated = UserMessage.create({
      id: item.id,
      meta: new MessageMeta(item.meta),
      triggersStep: item.triggersStep,
      content: withDraftText(readyComposerImages.value, edit.text),
    });
    chatQueues.value?.update(target, item.id, updated);
  },
  { flush: "sync" },
);

watch(editingEntry, (entry) => {
  if (!entry && queueEdit.value) finishEditing(isEditingTarget(document.activeElement));
});

watch(
  () => props.sessionId,
  () => {
    isComposing.value = false;
    clearQueueEdit();
    clearUploads(draftUploads.value);
    closeLightbox();
  },
  { flush: "sync" },
);

function onFormSubmit() {
  if (isComposing.value) return;
  if (editingItemId.value !== null) {
    if (!attachmentStatus.value) finishEditing();
    return;
  }
  submitComposer();
}

const draftCommand = computed(() => {
  const match = draft.value.trimStart().match(/^\/(\S+)(?:\s+([\s\S]*))?$/);
  if (!match) return;
  const command = slashCommands.value?.commands.value.find((cmd) => cmd.name === match[1]);
  if (command) return { command, args: match[2]?.trim() };
});

function submitComposer(steered = false) {
  if (!(steered ? canSteer.value : canSend.value)) return;
  if (draftCommand.value) {
    const { command, args } = draftCommand.value;
    if (command.requiresArgs && !args) applySlashCommand(command, false);
    else void runSlashCommand(command, args);
    return;
  }
  const content = withDraftText(readyComposerImages.value, draft.value);
  const queueing = willQueue.value;
  const accepted = steered ? composer.steer(content) : composer.send(content);
  void accepted.then((sent) => {
    if (!sent) return;
    clearUploads(draftUploads.value);
    if (queueing) revealLatest(steered ? "pending" : "queue");
    emit("submit");
  });
}

function stop() {
  chatControl.value?.abort();
  messageInput.value?.focus();
}

onBeforeUnmount(() => {
  clearQueueEdit();
  clearUploads(draftUploads.value);
});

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

function onComposerDragLeave() {
  if (dragOverDepth === 0) return;
  dragOverDepth = Math.max(0, dragOverDepth - 1);
  if (dragOverDepth === 0) isDragOverComposer.value = false;
}

function onComposerPaste(event: ClipboardEvent) {
  const items = Array.from(event.clipboardData?.items ?? []);
  const files: File[] = [];
  for (const item of items) {
    if (item.kind === "file") {
      const file = item.getAsFile();
      if (file) files.push(file);
    }
  }
  if (files.length === 0) return;
  const hasText = Boolean(event.clipboardData?.getData("text/plain"));
  if (!hasText) event.preventDefault();
  addFiles(files);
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
  if (event.shiftKey || event.ctrlKey || event.metaKey) return false;
  const input = messageInput.value;
  if (!input || input.selectionStart !== input.selectionEnd) return false;
  const up = event.key === "ArrowUp";
  const cursor = input.selectionStart;
  if (event.altKey) {
    if (!up || filteredSlashCommands.value.length || input.value.slice(0, cursor).includes("\n")) return false;
    const last = flatQueueItems.value.at(-1);
    if (!last) return false;
    if (!event.repeat) void startEditing(last.item);
    return true;
  }
  const history = props.composerHistory;
  if (!history || cursor !== (up ? 0 : input.value.length)) return false;
  const caret = up ? history.navigateOlder(cursor) : history.navigateNewer(cursor);
  if (caret === null) return false;
  applyComposerCaret(caret);
  return true;
}

const slashMenuDismissed = ref(false);
const slashMenuFocused = ref(false);
const slashActiveIndex = ref(0);

const slashQuery = computed(() => {
  if (editingItemId.value !== null) return null;
  const trimmed = draft.value.trimStart();
  const match = trimmed.match(/^\/(\S*)$/);
  return match ? match[1]! : null;
});

const filteredSlashCommands = computed((): readonly UiSlashCommand[] => {
  const query = slashQuery.value;
  if (query === null || slashMenuDismissed.value || !slashMenuFocused.value) return [];
  return filterSlashCommands(slashCommands.value?.commands.value ?? [], query);
});

watch(filteredSlashCommands, (items) => {
  slashActiveIndex.value = Math.min(slashActiveIndex.value, Math.max(0, items.length - 1));
}, { flush: "sync" });

let draftRevision = 0;
watch(draft, () => {
  draftRevision++;
  slashMenuDismissed.value = false;
  slashActiveIndex.value = 0;
}, { flush: "sync" });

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
  const originalText = draft.value;
  const sessionId = props.sessionId;
  const restoreFocus = Boolean(document.activeElement?.closest(".slash-command-menu"));
  draft.value = "";
  const revision = draftRevision;
  slashMenuDismissed.value = true;
  try {
    await command.execute(args);
  } catch (error) {
    if (props.sessionId === sessionId && draftRevision === revision && draft.value === "") {
      draft.value = originalText;
    }
    notifications.error(error instanceof Error ? error.message : `Could not run /${command.name}.`);
    return;
  } finally {
    if (restoreFocus) void nextTick(() => {
      if (props.sessionId === sessionId && document.activeElement === document.body) focusInput();
    });
  }
  if (props.sessionId === sessionId) emit("submit");
}

function dismissSlashMenu() {
  messageInput.value?.focus();
  slashMenuDismissed.value = true;
}

function onComposerBlur(event: FocusEvent) {
  isComposing.value = false;
  if (event.relatedTarget instanceof Element && event.relatedTarget.closest(".slash-command-menu")) return;
  slashMenuFocused.value = false;
  slashMenuDismissed.value = true;
}

function onComposerKeydown(event: KeyboardEvent) {
  if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || isComposing.value) return;
  const modified = event.metaKey || event.ctrlKey;
  const slashItems = filteredSlashCommands.value;
  if (slashItems.length && !event.shiftKey && !event.altKey && !modified) {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : -1;
      slashActiveIndex.value = (slashActiveIndex.value + step + slashItems.length) % slashItems.length;
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      slashMenuDismissed.value = true;
      return;
    }
    if (event.key === "Tab" || event.key === "Enter") {
      event.preventDefault();
      const submit = event.key === "Enter";
      if (submit && event.repeat) return;
      const item = slashItems[slashActiveIndex.value];
      if (item) applySlashCommand(item, submit);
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
  event.preventDefault();
  if (event.repeat) return;
  if (modified) steer();
  else onFormSubmit();
}

function reuseMessage(message: UserMessage) {
  if (editingItemId.value !== null) return;
  if (
    (draft.value.trim() || composerImages.value.length) &&
    !window.confirm("Replace the current draft with this prompt?")
  ) {
    return;
  }
  clearUploads(draftUploads.value);
  composer.draft.value = withDraftText(getPendingImages(message), getPendingText(message));
  void nextTick(() => messageInput.value?.focus());
}

async function removeQueueItem(itemId: MessageId) {
  await queueListRef.value?.removeQueueItem(itemId);
}

function onQueueRemoved() {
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
  turnActions: (id: MessageId) => queueListRef.value?.turnActions(id),
  flatQueueItems,
  totalQueuedCount,
  editingItemId,
  canEdit: computed(() => editingItemId.value === null || !attachmentStatus.value),
  canReuse: computed(() => editingItemId.value === null),
});
</script>

<template>
  <div class="composer-area">
    <ChatQueueList
      ref="queueListRef"
      :session-id="sessionId"
      :queues="chatQueues"
      :running="isSessionRunning"
      :starting-message="composer.startingMessage.value"
      :is-optimistic="isOptimistic"
      :editing-item-id="editingItemId"
      :editing-disabled="Boolean(attachmentStatus)"
      :steer-disabled="!canSteer"
      :image-src="imageSrc"
      :image-unavailable="imageUnavailable"
      @edit="startEditing"
      @steer="steer"
      @focus-composer="focusInput()"
      @removed="onQueueRemoved"
      @open-lightbox="openImageBlocksLightbox"
      @retry-image="retrySavedImage"
      @image-error="failedImageUrls.add($event)"
      @queue-contextmenu="(item, event) => emit('queue-contextmenu', item, event)"
      @remember-menu-focus="emit('remember-menu-focus', $event)"
    />

    <ChatComposerHeaderSlot :session-id="sessionId" />

    <ChatComposerAboveInputSlot :session-id="sessionId" />
    <slot name="above-input" />

    <div class="composer-shell">
      <SlashCommandMenu
        :id="slashMenuId"
        :items="filteredSlashCommands"
        :active-index="slashActiveIndex"
        @select="applySlashCommand($event, true)"
        @hover="slashActiveIndex = $event"
        @dismiss="dismissSlashMenu"
        @focusout="onComposerBlur"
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
              :title="image.error ?? (composerImageUnavailable(image) ? `${image.filename ?? 'Image'} is unavailable` : image.filename ?? 'Preview image')"
              :aria-label="composerImageUnavailable(image) ? `${image.filename ?? 'Image'} is unavailable` : `Preview ${image.filename ?? 'attached image'}`"
              :disabled="composerImageUnavailable(image)"
              @click="openComposerLightbox(index)"
            >
              <span v-if="composerImageUnavailable(image)" class="i-codicon-warning" aria-hidden="true" />
              <img v-else-if="composerPreviewSrc(image)" :src="composerPreviewSrc(image)" :alt="image.filename ?? 'Attached image'" @error="failedImageUrls.add(composerPreviewSrc(image)!)" />
              <span v-else class="i-codicon-loading composer-image-spinner" aria-hidden="true" />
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
              @click.stop="uploadComposerImage(image); focusInput()"
            >
              <span class="i-codicon-refresh" />
            </button>
            <button
              v-else-if="image.uploaded?.fileId && unavailableImages.has(image.uploaded.fileId)"
              type="button"
              class="composer-image-retry"
              :title="`Retry loading ${image.filename ?? 'image'}`"
              :aria-label="`Retry loading ${image.filename ?? 'image'}`"
              @click.stop="retryComposerPreview(image, $event)"
            >
              <span class="i-codicon-refresh" aria-hidden="true" />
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
          aria-autocomplete="list"
          :aria-controls="filteredSlashCommands.length ? slashMenuId : undefined"
          :aria-activedescendant="filteredSlashCommands[slashActiveIndex] ? `${slashMenuId}-${slashActiveIndex}` : undefined"
          :aria-describedby="attachmentStatus ? attachmentStatusId : undefined"
          :title="queueHint"
          :placeholder="
            editingItemId !== null
              ? 'Edit message…'
              : isSessionRunning
                ? 'Write a follow-up…'
                : 'Message Harness…'
          "
          @focus="slashMenuFocused = true; slashMenuDismissed = false"
          @blur="onComposerBlur"
          @compositionstart="isComposing = true"
          @compositionend="isComposing = false"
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
              accept="image/png,image/jpeg,image/gif,image/webp,.png,.jpg,.jpeg,.gif,.webp"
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
            <IconButton
              v-if="steerAction"
              class="steer-action"
              icon="i-codicon-send"
              :disabled="!canSteer"
              :label="steerAction"
              aria-keyshortcuts="Control+Enter Meta+Enter"
              :title="`${steerAction} (${steerShortcut})`"
              @click="focusInput(); steer()"
            />
            <button
              v-if="editingItemId !== null"
              class="done-edit-button"
              type="submit"
              :disabled="Boolean(attachmentStatus)"
              aria-label="Finish editing"
              title="Finish editing (Enter or Esc)"
            >
              Done
            </button>
            <button
              v-else-if="!stopIsPrimary"
              class="send-button primary"
              type="submit"
              :disabled="!canSend"
              @click="focusInput()"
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
.composer-area > .composer-shell {
  flex-shrink: 0;
}
.composer-area > :not(.composer-shell) {
  min-height: 0;
}
.composer-shell {
  position: relative;
  contain: layout style;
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
  display: grid;
  place-items: center;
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
    width: 32px;
    height: 32px;
    top: 0;
    right: 0;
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
  color: var(--button-fg, white);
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
  color: var(--button-fg, white);
  font-size: 12px;
}
.done-edit-button:hover {
  background: var(--button-hover);
}
@container (max-width: 480px) {
  .composer-toolbar:has(.steer-action) {
    flex-wrap: wrap;
    row-gap: 4px;
  }
  .composer-toolbar-right:has(.steer-action) {
    max-width: 100%;
    margin-left: auto;
    flex-wrap: wrap;
    justify-content: flex-end;
  }
  .composer-area {
    padding: 0 10px 10px;
  }
  .composer-toolbar :deep(.menu-trigger) {
    font-size: 10px;
  }
}
</style>
