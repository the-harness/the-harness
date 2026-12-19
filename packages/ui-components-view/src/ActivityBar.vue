<!-- UI reference skill: vscode-ui; revision: 4378eb0b965339a354d357fcb5ae33d2e10bf20e; components: ActivityBar, CompositeBar. Adaptation: Harness view navigation with VS Code Classic drag-and-drop reordering; horizontal placement, click behavior, and DnD indicators follow VS Code b0cde0ca5a61c7980ff9045ddd201ce968410e85 sidebarPart.ts, paneCompositeBar.ts, compositeBar.ts, activityaction.css, and paneCompositePart.css. -->
<!-- Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT License. -->
<script setup lang="ts">
import { ActionMenu } from "@harness/ui-components-base";
import { useEventListener } from "@vueuse/core";
import { nextTick, onBeforeUnmount, shallowRef, toValue, useTemplateRef, watch } from "vue";
import { RovingFocusGroup, RovingFocusItem } from "reka-ui";
import {
  ACTIVITY_BAR_DRAG_MIME,
  clearActivityBarDrag,
  getActivityBarDrag,
  measureActivityBarItems,
  resolveActivityBarDropTarget,
  startActivityBarDrag,
  type ActivityBarDropTarget,
  type DropPosition,
} from "./activityBarDnd.ts";
import type { ActivityBarContribution, ActivityBarLocation } from "./types.ts";

const props = defineProps<{
  position: ActivityBarLocation;
  side: "left" | "right";
  views: readonly ActivityBarContribution[];
  visible: ReadonlySet<string>;
}>();
const emit = defineEmits<{
  activate: [id: string, keyboard: boolean];
  reorder: [id: string, targetId: string, position: DropPosition];
}>();

const barId = Symbol("activity-bar");
const draggingId = shallowRef<string | null>(null);
const dropTarget = shallowRef<ActivityBarDropTarget | null>(null);

const group = useTemplateRef<InstanceType<typeof RovingFocusGroup>>("group");
function selectedItem() {
  return group.value?.getItems().find(({ ref }) => props.visible.has(ref.dataset.viewId ?? ""));
}
function focus(id?: string) {
  const item = group.value?.getItems().find(({ ref }) => id && ref.dataset.viewId === id);
  (item ?? selectedItem() ?? group.value?.getItems()[0])?.ref.focus();
}
defineExpose({ focus });

function clearDrag() {
  clearActivityBarDrag(barId);
  draggingId.value = null;
  dropTarget.value = null;
}

function isNonViewControl(target: EventTarget | null, container: HTMLElement): boolean {
  if (!(target instanceof Element)) return false;
  const control = target.closest("button:not([data-view-id])");
  return Boolean(control && container.contains(control));
}

function onDragStart(event: DragEvent) {
  const container = event.currentTarget;
  if (!(container instanceof HTMLElement)) return;
  const button =
    event.target instanceof Element ? event.target.closest<HTMLElement>("[data-view-id]") : null;
  const viewId = button && container.contains(button) ? button.dataset.viewId : undefined;
  if (!viewId || !props.views.some((view) => view.id === viewId)) return;

  event.stopPropagation();
  draggingId.value = viewId;
  dropTarget.value = null;
  startActivityBarDrag(barId, viewId);

  // Blur before capturing drag image so focus rings do not linger during drag.
  button.blur();

  if (event.dataTransfer) {
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData(ACTIVITY_BAR_DRAG_MIME, viewId);
    event.dataTransfer.setData("text/plain", viewId);
    if (typeof event.dataTransfer.setDragImage === "function") {
      event.dataTransfer.setDragImage(button, 0, 0);
    }
  }
}

function updateDropTarget(event: DragEvent) {
  const container = event.currentTarget;
  if (!(container instanceof HTMLElement)) return;
  const draggedId = getActivityBarDrag(barId);
  if (!draggedId) return;

  if (isNonViewControl(event.target, container)) {
    dropTarget.value = null;
    if (event.dataTransfer) event.dataTransfer.dropEffect = "none";
    return;
  }

  const orientation = props.position === "side" ? "vertical" : "horizontal";
  const items = measureActivityBarItems(container, orientation);
  const pointer = orientation === "vertical" ? event.clientY : event.clientX;
  const next = resolveActivityBarDropTarget(items, pointer, draggedId, dropTarget.value);
  dropTarget.value = next;

  if (next) {
    event.preventDefault();
    event.stopPropagation();
    if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
  } else if (event.dataTransfer) {
    event.dataTransfer.dropEffect = "none";
  }
}

function onDragLeave(event: DragEvent) {
  if (!getActivityBarDrag(barId)) return;
  const container = event.currentTarget;
  const related = event.relatedTarget;
  if (container instanceof HTMLElement && related instanceof Node && container.contains(related)) {
    return;
  }
  dropTarget.value = null;
}

function onDrop(event: DragEvent) {
  const container = event.currentTarget;
  if (!(container instanceof HTMLElement)) return;
  const draggedId = getActivityBarDrag(barId);
  if (!draggedId) return;

  let target = dropTarget.value;
  if (isNonViewControl(event.target, container)) {
    target = null;
  } else if (event.clientX !== 0 || event.clientY !== 0) {
    const orientation = props.position === "side" ? "vertical" : "horizontal";
    const items = measureActivityBarItems(container, orientation);
    const pointer = orientation === "vertical" ? event.clientY : event.clientX;
    target = resolveActivityBarDropTarget(items, pointer, draggedId, dropTarget.value);
  }

  // Clear before emitting in case reordering moves or destroys the dragged DOM node before dragend fires.
  clearDrag();

  if (!target) return;
  event.preventDefault();
  event.stopPropagation();
  emit("reorder", draggedId, target.targetId, target.position);
}

function onDragEnd() {
  if (getActivityBarDrag(barId) || draggingId.value || dropTarget.value) {
    clearDrag();
  }
}

function dropPosition(viewId: string): DropPosition | undefined {
  return dropTarget.value?.targetId === viewId ? dropTarget.value.position : undefined;
}

function dropEdge(viewId: string, index: number): "start" | "end" | undefined {
  if (dropTarget.value?.targetId !== viewId) return undefined;
  if (dropTarget.value.position === "before" && index === 0) return "start";
  if (dropTarget.value.position === "after" && index === props.views.length - 1) return "end";
  return undefined;
}

useEventListener(window, "dragend", onDragEnd);
useEventListener(window, "blur", onDragEnd);
onBeforeUnmount(clearDrag);

watch(() => props.views.map((view) => view.id), async (ids) => {
  if (draggingId.value && !ids.includes(draggingId.value)) clearDrag();
  else if (dropTarget.value && !ids.includes(dropTarget.value.targetId)) dropTarget.value = null;
  const focused = document.activeElement;
  if (!(focused instanceof HTMLElement) || !group.value?.getItems().some(({ ref }) => ref === focused)) return;
  if (!focused.dataset.viewId || ids.includes(focused.dataset.viewId)) return;
  await nextTick();
  if (!focused.isConnected && document.activeElement === document.body) focus();
});
watch(
  [() => props.views.find((view) => props.visible.has(view.id))?.id, group],
  (_next, _prev, onCleanup) => {
    if (typeof requestAnimationFrame !== "function") return;
    const rafId = requestAnimationFrame(() => {
      const target = selectedItem()?.ref;
      const container = target?.parentElement;
      if (
        target &&
        container &&
        (container.scrollHeight > container.clientHeight || container.scrollWidth > container.clientWidth)
      ) {
        target.scrollIntoView({ block: "nearest", inline: "nearest" });
      }
    });
    onCleanup(() => cancelAnimationFrame(rafId));
  },
  { flush: "post" },
);
</script>

<template>
  <RovingFocusGroup
    ref="group"
    as="nav"
    :loop="position !== 'side'"
    :orientation="position === 'side' ? 'vertical' : 'horizontal'"
    class="activity-bar"
    :class="[side, position, { horizontal: position !== 'side' }]"
    aria-label="Workbench views"
    @pointerdown.stop
    @mousedown.stop
    @dblclick.stop
    @dragstart="onDragStart"
    @dragenter="updateDropTarget"
    @dragover="updateDropTarget"
    @dragleave="onDragLeave"
    @drop="onDrop"
    @dragend="onDragEnd"
  >
    <RovingFocusItem v-for="(view, index) in views" :key="view.id" :active="visible.has(view.id)" as-child>
      <ActionMenu
        v-if="'menu' in view"
        :data-view-id="view.id"
        :data-drop-position="dropPosition(view.id)"
        :data-drop-edge="dropEdge(view.id, index)"
        draggable="true"
        :label="view.title"
        :groups="toValue(view.menu)"
        :side="position === 'side' ? (side === 'left' ? 'right' : 'left') : 'bottom'"
      >
        <span :class="view.icon" aria-hidden="true" />
      </ActionMenu>
      <button
        v-else
        type="button"
        :data-view-id="view.id"
        :data-drop-position="dropPosition(view.id)"
        :data-drop-edge="dropEdge(view.id, index)"
        draggable="true"
        :aria-label="view.title"
        :title="view.title"
        :class="{ active: 'run' in view ? toValue(view.active) : visible.has(view.id) }"
        :aria-expanded="'run' in view ? undefined : visible.has(view.id)"
        :aria-pressed="'run' in view ? toValue(view.active) : undefined"
        @click="'run' in view ? view.run() : $emit('activate', view.id, $event.detail === 0)"
      >
        <span :class="view.icon" aria-hidden="true" />
      </button>
    </RovingFocusItem>
    <slot />
  </RovingFocusGroup>
</template>

<style scoped>
.activity-bar {
  --activity-background: var(--vscode-activityBar-background, var(--surface));
  --activity-foreground: var(--vscode-activityBar-foreground, var(--strong));
  --activity-inactive: var(--vscode-activityBar-inactiveForeground, var(--muted));
  --activity-active-background: var(--vscode-activityBar-activeBackground, transparent);
  --activity-active-border: var(--vscode-activityBar-activeBorder, var(--activity-border));
  --activity-drop-border: var(
    --vscode-activityBar-dropBorder,
    var(--vscode-contrastActiveBorder, var(--activity-foreground))
  );
  width: 48px;
  flex-shrink: 0;
  overflow: auto;
  scrollbar-width: thin;
  display: flex;
  flex-direction: column;
  background: var(--activity-background);
  border-right: 1px solid var(--vscode-activityBar-border, var(--border));
}

.activity-bar.right {
  border-right: 0;
  border-left: 1px solid var(--vscode-activityBar-border, var(--border));
}

.activity-bar > :deep(button) {
  position: relative;
  flex-shrink: 0;
  display: grid;
  place-content: center;
  height: 48px;
  width: 100%;
  font-size: 23px;
  color: var(--activity-inactive);
}

.activity-bar > :deep(button:hover),
.activity-bar > :deep(button.active),
.activity-bar > :deep(button[data-state="open"]) {
  color: var(--activity-foreground);
}

.activity-bar > :deep(button.active) {
  background: var(--activity-active-background);
}

.activity-bar > :deep(button[data-state="open"]) {
  background: var(--hover);
}

.activity-bar > :deep(button.active:before) {
  content: "";
  position: absolute;
  left: 0;
  height: 100%;
  width: 2px;
  top: 0;
  background: var(--activity-active-border);
}

.activity-bar.right > :deep(button.active:before) {
  left: auto;
  right: 0;
}

.activity-bar.horizontal {
  --activity-background: var(--vscode-activityBarTop-background, var(--surface));
  --activity-foreground: var(--vscode-activityBarTop-foreground, var(--strong));
  --activity-inactive: var(--vscode-activityBarTop-inactiveForeground, var(--muted));
  --activity-active-background: var(--vscode-activityBarTop-activeBackground, transparent);
  --activity-active-border: var(--vscode-activityBarTop-activeBorder, var(--selection-border));
  --activity-drop-border: var(
    --vscode-activityBarTop-dropBorder,
    var(--vscode-panel-dropBorder, var(--vscode-contrastActiveBorder, var(--activity-foreground)))
  );
  box-sizing: border-box;
  flex-direction: row;
  flex-wrap: nowrap;
  align-items: center;
  width: 100%;
  min-width: 0;
  height: 35px;
  min-height: 35px;
  padding-inline: 6px;
  border: 0;
  gap: 2px;
  overflow-x: auto;
  overflow-y: hidden;
  scrollbar-width: none;
}

.activity-bar.horizontal::-webkit-scrollbar {
  display: none;
}

.activity-bar.horizontal > :deep(button) {
  flex-shrink: 0;
  width: 26px;
  height: 35px;
  font-size: 16px;
}

.activity-bar.horizontal > :deep(button.active:before) {
  left: 2px;
  right: 2px;
  top: auto;
  bottom: 1px;
  width: auto;
  height: 1px;
}

.activity-bar.bottom > :deep(button.active:before) {
  top: 3px;
  bottom: auto;
}

.activity-bar.horizontal > :deep(button.active:focus-visible) {
  outline: none;
}

.activity-bar.horizontal > :deep(button.active:focus-visible:before) {
  height: 2px;
  background: var(--selection-border);
}

.activity-bar > :deep(button[data-drop-position]):after {
  content: "";
  position: absolute;
  z-index: 2;
  pointer-events: none;
  background: var(--activity-drop-border);
}

.activity-bar:not(.horizontal) > :deep(button[data-drop-position]):after {
  left: 0;
  right: 0;
  height: 2px;
}

.activity-bar:not(.horizontal) > :deep(button[data-drop-position="before"]):after {
  top: -1px;
}

.activity-bar:not(.horizontal) > :deep(button[data-drop-position="before"][data-drop-edge="start"]):after {
  top: 0;
}

.activity-bar:not(.horizontal) > :deep(button[data-drop-position="after"]):after {
  bottom: -1px;
}

.activity-bar:not(.horizontal) > :deep(button[data-drop-position="after"][data-drop-edge="end"]):after {
  bottom: 0;
}

.activity-bar.horizontal > :deep(button[data-drop-position]):after {
  top: 50%;
  width: 2px;
  height: 24px;
  transform: translateY(-50%);
}

.activity-bar.horizontal > :deep(button[data-drop-position="before"]):after {
  left: -2px;
}

.activity-bar.horizontal > :deep(button[data-drop-position="before"][data-drop-edge="start"]):after {
  left: 0;
}

.activity-bar.horizontal > :deep(button[data-drop-position="after"]):after {
  right: -2px;
}

.activity-bar.horizontal > :deep(button[data-drop-position="after"][data-drop-edge="end"]):after {
  right: 0;
}

@media (forced-colors: active) {
  .activity-bar > :deep(button[data-drop-position]):after {
    background: Highlight;
    forced-color-adjust: none;
  }
}

@media (max-width: 600px) {
  .activity-bar:not(.horizontal) {
    width: 40px;
  }

  .activity-bar:not(.horizontal) > :deep(button) {
    height: 44px;
    font-size: 21px;
  }
}
</style>
