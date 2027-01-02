<!-- UI reference skill: vscode-ui; revision: 4378eb0b965339a354d357fcb5ae33d2e10bf20e; components: List, ActionBar. Adaptation: Keyboard navigation and turn actions for queued chat messages. -->
<!-- Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT License. -->
<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from "vue";
import { ChatInlineBlockSlot } from "@harness/chat-transcript/ui";
import { TextBlock, type ImageBlock, type MessageId, type UserMessage } from "@harness/llm";
import type { SessionId } from "@harness/session-manager/types";
import { IconButton, MenuAction } from "@harness/ui-components-base";
import { formatKeybinding } from "@harness/ui-keybindings";
import {
  getPendingImages,
  getPendingText,
  type UiChatQueueService,
  type QueueTreeEntry,
  type SyncListTarget,
} from "../index.ts";
import { getPendingTurnGroup } from "../../contract.ts";

function getPendingTextBlocks(message: UserMessage): readonly TextBlock[] {
  return message.content.filter((block): block is TextBlock => block instanceof TextBlock);
}

const props = defineProps<{
  readonly sessionId: SessionId;
  readonly running: boolean;
  readonly steerDisabled: boolean;
  readonly editingItemId: MessageId | null;
  readonly editingDisabled?: boolean;
  readonly queues?: UiChatQueueService;
  readonly startingMessage?: UserMessage;
  readonly isOptimistic?: (id: MessageId) => boolean;
  readonly imageSrc: (block: ImageBlock) => string | undefined;
  readonly imageUnavailable: (block: ImageBlock) => boolean;
}>();

const emit = defineEmits<{
  edit: [item: UserMessage];
  steer: [id: MessageId];
  "focus-composer": [];
  removed: [];
  "open-lightbox": [images: readonly ImageBlock[], index: number];
  "retry-image": [image: ImageBlock];
  "image-error": [url: string];
  "queue-contextmenu": [item: UserMessage, event: MouseEvent | KeyboardEvent];
  "remember-menu-focus": [event: PointerEvent];
}>();

const TREE_INDENT_PX = 20;

type QueueRow = QueueTreeEntry & { readonly turn: number };

const flatQueueItems = computed(() => {
  const entries: QueueRow[] = [];
  const pending = props.queues?.pending.value ?? [];
  const starting = props.startingMessage;
  function addPending(item: UserMessage, index: number) {
    if (props.isOptimistic?.(item.id)) return;
    entries.push({
      item,
      target: "pending",
      turn: 0,
      index,
      flatIndex: entries.length,
      depth: entries.length === 0 ? 0 : 1,
    });
  }
  pending.forEach(addPending);
  if (starting && !pending.some((item) => item.id === starting.id)) {
    addPending(starting, pending.length);
  }

  const queued = props.queues?.queue.value ?? [];
  let turn = 0;
  let previousGroup: string | undefined;
  for (const [index, item] of queued.entries()) {
    const group = getPendingTurnGroup(item);
    const nested = group === previousGroup;
    if (!nested) turn++;
    entries.push({
      item,
      target: "queue",
      turn,
      index,
      flatIndex: entries.length,
      depth: nested ? 1 : 0,
    });
    previousGroup = group;
  }
  return entries;
});

const totalQueuedCount = computed(() => flatQueueItems.value.length);
const queueList = ref<HTMLDivElement | null>(null);
const turnHeads = computed(() =>
  flatQueueItems.value.filter((row) => row.target === "queue" && row.depth === 0),
);

function turnLabel(entry: QueueRow): string {
  if (entry.target === "queue") return `Queued ${entry.turn}`;
  return props.running ? "Next step" : "Pending";
}

function rowButton(index: number) {
  return queueList.value?.children[index]?.querySelector<HTMLButtonElement>(".pending-message");
}

function moveTurn(row: QueueRow, direction: -1 | 1) {
  if (row.target !== "queue") return;
  const heads = turnHeads.value;
  const index = row.turn - 1;
  if (!heads[index + direction]) return;
  const before = heads[direction < 0 ? index - 1 : index + 2];
  const ids = flatQueueItems.value
    .slice(heads[index]!.flatIndex, heads[index + 1]?.flatIndex)
    .map(({ item }) => item.id);
  const button = rowButton(row.flatIndex);
  props.queues?.move("queue", "queue", ids, before?.item.id ?? null);
  void nextTick(() => button?.focus());
}

const shortcut = (key: string) => ({ formatted: { value: formatKeybinding(key) } });
const steerShortcut = shortcut("mod+enter");
const moveActions = [
  { id: "move-up", label: "Move Turn Up", shortcut: shortcut("alt+up"), direction: -1 },
  { id: "move-down", label: "Move Turn Down", shortcut: shortcut("alt+down"), direction: 1 },
] as const;

function turnActions(id: MessageId): MenuAction[] {
  const row = flatQueueItems.value.find((entry) => entry.item.id === id);
  if (row?.target !== "queue") return [];
  const actions: MenuAction[] = [];
  if (props.running) {
    actions.push(MenuAction.create({
      id: "steer",
      label: `Steer with Turn ${row.turn}`,
      shortcut: steerShortcut,
      disabled: props.steerDisabled,
      run: () => emit("steer", id),
    }));
  }
  if (turnHeads.value.length > 1) {
    for (const { direction, ...action } of moveActions) {
      actions.push(MenuAction.create({
        ...action,
        disabled: !turnHeads.value[row.turn - 1 + direction],
        run: () => moveTurn(row, direction),
      }));
    }
  }
  return actions;
}

function onRowKeydown(entry: QueueRow, event: KeyboardEvent) {
  if (
    event.defaultPrevented ||
    event.isComposing ||
    event.keyCode === 229 ||
    event.shiftKey ||
    dragState.value
  ) return;
  const { key, altKey, metaKey, ctrlKey } = event;
  if (ctrlKey || metaKey) {
    if (key !== "Enter" || altKey || !props.running || entry.target !== "queue") return;
    event.preventDefault();
    if (!event.repeat && !props.steerDisabled) emit("steer", entry.item.id);
    return;
  }
  if (key === "ArrowUp" || key === "ArrowDown") {
    event.preventDefault();
    const direction = key === "ArrowUp" ? -1 : 1;
    if (altKey) moveTurn(entry, direction);
    else if (entry.flatIndex + direction === totalQueuedCount.value) emit("focus-composer");
    else rowButton(entry.flatIndex + direction)?.focus();
  } else if (!altKey && (key === "Delete" || key === "Backspace")) {
    event.preventDefault();
    if (!event.repeat) void removeQueueItem(entry.item.id);
  } else if (!altKey && key === "Escape") {
    event.preventDefault();
    emit("focus-composer");
  }
}

const dragState = ref<{
  readonly fromFlat: number;
  readonly hoverFlat: number;
  readonly targetDepth: 0 | 1;
  readonly offsetY: number;
  readonly draggedHeight: number;
} | null>(null);

function isNested(entry: QueueRow) {
  const drag = dragState.value;
  return (drag?.fromFlat === entry.flatIndex ? drag.targetDepth : entry.depth) === 1;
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

onBeforeUnmount(cancelActiveDrag);
watch(() => props.sessionId, cancelActiveDrag);

watch(flatQueueItems, (rows, previous) => {
  if (dragState.value) {
    const changed = rows.length !== previous.length ||
      rows.some((row, i) => row.item.id !== previous[i]?.item.id || row.turn !== previous[i]?.turn);
    if (changed) cancelActiveDrag();
  }

  const focused = document.activeElement;
  if (!(focused instanceof HTMLElement) || !queueList.value?.contains(focused)) return;
  void nextTick(() => {
    if (document.activeElement === document.body && queueList.value?.contains(focused)) focused.focus();
  });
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
  const startScrollTop = listEl.scrollTop;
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
    targetDepth: initialDepth,
    offsetY: 0,
    draggedHeight,
  };

  const resolveDepth = (hoverFlat: number, rawDeltaX: number): 0 | 1 => {
    const prev = remaining[hoverFlat - 1];
    const next = remaining[hoverFlat];
    if (!prev) return 0;
    if (prev.turn === next?.turn) return 1;
    const effectiveX = initialDepth * TREE_INDENT_PX + rawDeltaX;
    return effectiveX >= TREE_INDENT_PX / 2 ? 1 : 0;
  };

  let lastPointerEvent = event;
  const onPointerMove = (moveEvent: PointerEvent) => {
    if (moveEvent.pointerId !== pointerId || props.sessionId !== sessionId) return;
    lastPointerEvent = moveEvent;
    const active = dragState.value;
    if (!active) return;

    const rawDeltaX = moveEvent.clientX - startX;
    const rawDeltaY = moveEvent.clientY - startY + listEl.scrollTop - startScrollTop;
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

  const onScroll = () => onPointerMove(lastPointerEvent);

  const onDragKeydown = (keyEvent: KeyboardEvent) => {
    if (keyEvent.key !== "Escape") return;
    keyEvent.preventDefault();
    keyEvent.stopPropagation();
    cancelActiveDrag();
  };

  const cleanup = () => {
    listEl.removeEventListener("scroll", onScroll);
    window.removeEventListener("keydown", onDragKeydown, true);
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
    onPointerMove(endEvent);
    cleanup();

    const active = dragState.value;
    if (!active) return;

    const { hoverFlat, targetDepth } = active;
    dragState.value = null;
    if (hoverFlat === fromFlat && targetDepth === initialDepth) return;

    const before = remaining[hoverFlat];
    const move = (toTarget: SyncListTarget, turnGroup?: string) => {
      const beforeId = before?.target === toTarget ? before.item.id : null;
      const group = toTarget === "queue" ? turnGroup : undefined;
      props.queues?.move(source.target, toTarget, [source.item.id], beforeId, group);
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
  listEl.addEventListener("scroll", onScroll);
  window.addEventListener("keydown", onDragKeydown, true);
  window.addEventListener("pointermove", onPointerMove, true);
  window.addEventListener("pointerup", onPointerEnd, true);
  window.addEventListener("pointercancel", onPointerEnd, true);
}

async function removeQueueItem(itemId: MessageId) {
  const entry = flatQueueItems.value.find(({ item }) => item.id === itemId);
  if (!entry) return;
  props.queues?.remove(entry.target, entry.item.id);
  await nextTick();
  emit("removed");
}

defineExpose({
  queueList,
  flatQueueItems,
  totalQueuedCount,
  removeQueueItem,
  turnActions,
});
</script>

<template>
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
          'is-nested': isNested(entry),
          editing: editingItemId === entry.item.id,
          dragging: dragState?.fromFlat === entry.flatIndex,
          reordering: dragState !== null && dragState.fromFlat !== entry.flatIndex,
        }"
        :style="getItemDragStyle(entry.flatIndex)"
      >
        <span
          class="pending-grip"
          :title="`${turnLabel(entry)} · Drag to reorder, right to group, left to split`"
          aria-hidden="true"
          @pointerdown="onGripPointerDown(entry.flatIndex, $event)"
        >
          <span v-if="isNested(entry)" class="i-codicon-indent" />
          <span v-else-if="entry.target === 'pending'" :class="running ? 'i-codicon-send' : 'i-codicon-debug-pause'" />
          <span v-else>{{ entry.turn }}</span>
          <span class="i-codicon-gripper" />
        </span>
        <div class="pending-body">
          <span v-if="getPendingImages(entry.item).length" class="pending-images">
            <button
              v-for="(image, imgIndex) in getPendingImages(entry.item)"
              :key="`${image.fileId ?? image.url}:${imgIndex}`"
              type="button"
              class="pending-image-thumb"
              :title="imageUnavailable(image) ? `Retry ${image.filename ?? 'image'}` : image.filename ?? 'View image'"
              :aria-label="imageUnavailable(image) ? `Retry ${image.filename ?? 'image'}` : `Preview ${image.filename ?? 'queued image'}`"
              @click.stop="imageUnavailable(image) ? emit('retry-image', image) : emit('open-lightbox', getPendingImages(entry.item), imgIndex)"
            >
              <span v-if="imageUnavailable(image)" class="i-codicon-warning" aria-hidden="true" />
              <img v-else-if="imageSrc(image)" :src="imageSrc(image)" :alt="image.filename ?? 'Queued image'" @error="emit('image-error', imageSrc(image)!)" />
              <span v-else class="i-codicon-loading composer-image-spinner" aria-hidden="true" />
            </button>
          </span>
          <button
            type="button"
            class="pending-message"
            :title="getPendingText(entry.item) || undefined"
            :aria-description="turnLabel(entry)"
            :aria-current="editingItemId === entry.item.id ? 'true' : undefined"
            :disabled="editingItemId !== null && Boolean(editingDisabled)"
            @keydown="onRowKeydown(entry, $event)"
            @click="emit('edit', entry.item)"
          >
            <span class="sr-only">
              Edit {{ entry.target === "pending" ? "pending input" : "queued message" }}
              {{ (entry.target === "pending" ? entry.flatIndex : entry.index) + 1 }}:
            </span>
            <span class="pending-text">
              <template v-if="getPendingText(entry.item)">
                <ChatInlineBlockSlot
                  v-for="(block, idx) in getPendingTextBlocks(entry.item)"
                  :key="idx"
                  :block="block"
                  :session-id="sessionId"
                >
                  {{ block.text }}
                </ChatInlineBlockSlot>
              </template>
              <template v-else>{{ getPendingImages(entry.item).length ? "Image attachment" : "Empty message" }}</template>
            </span>
            <span v-if="editingItemId === entry.item.id" class="i-codicon-edit" aria-hidden="true" />
          </button>
        </div>
        <div class="pending-item-actions">
          <IconButton
            icon="i-codicon-ellipsis"
            label="Message actions"
            aria-haspopup="menu"
            @click="emit('queue-contextmenu', entry.item, $event)"
          />
          <IconButton
            icon="i-codicon-trash"
            :label="
              entry.target === 'pending'
                ? `Remove pending input ${entry.flatIndex + 1}`
                : `Remove queued message ${entry.index + 1}`
            "
            @click="removeQueueItem(entry.item.id)"
          />
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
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
.pending-item.is-pending-turn {
  box-shadow: inset 2px 0 var(--accent);
  background: color-mix(in srgb, var(--accent) 5%, var(--surface));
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
  color: var(--muted);
  font-variant-numeric: tabular-nums;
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
.is-pending-turn .pending-grip {
  color: var(--accent);
}
.pending-grip .i-codicon-gripper {
  display: none;
}
@media (hover: hover) {
  .pending-grip:hover > :first-child {
    display: none;
  }
  .pending-grip:hover .i-codicon-gripper {
    display: inline-block;
    color: var(--strong);
  }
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
.pending-item.editing .pending-grip,
.pending-item.editing .pending-message,
.pending-item.editing .pending-text {
  color: var(--selected-fg, var(--strong));
}
.pending-images {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
  max-width: 40%;
  overflow-x: auto;
  scrollbar-width: thin;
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
@container (max-width: 400px) {
  .pending-images {
    max-width: min(40%, 60px);
  }
}
@media (hover: none), (pointer: coarse) {
  .pending-item-actions {
    opacity: 1;
    pointer-events: auto;
  }
  .pending-item-actions :deep(.icon-button) {
    width: 30px;
    height: 30px;
  }
}
.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
}
</style>
