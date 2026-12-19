<!--
  UI reference skill: vscode-ui
  Reference revision: 4378eb0b965339a354d357fcb5ae33d2e10bf20e
  Reference components: TreeView
  Adaptation: Standalone tree with descriptive row names, row-action focus restoration,
  stable empty-branch gutters and 8px child indentation.
-->
<script setup lang="ts">
import { computed, nextTick, ref, useId, watch, onMounted, onBeforeUnmount } from "vue";
import { useTree } from "./useTree";
import type { TreeNode, TreeAction, ContextMenuAnchor } from "./types";
import TreeActions from "./TreeActions.vue";
import { isContextMenuKey } from "./internal/contextMenuKeyboard";
import { StandardWheelEvent, type IMouseWheelEvent } from "./internal/standardWheelEvent";

const props = withDefaults(
  defineProps<{
    nodes: readonly TreeNode[];
    ariaLabel?: string;
    height?: number | "auto";
    multiple?: boolean;
    expandOnLabel?: boolean;
    compactFolders?: boolean;
    draggable?: boolean;
  }>(),
  { ariaLabel: "Tree", multiple: true, expandOnLabel: false, compactFolders: false, draggable: false },
);
const expanded = defineModel<string[]>("expandedIds", { default: () => [] });
const selected = defineModel<string[]>("selectedIds", { default: () => [] });
defineSlots<{
  icon?: (props: { node: TreeNode; expanded: boolean }) => unknown;
  label?: (props: { node: TreeNode; compressedNodes?: readonly TreeNode[] }) => unknown;
  actions?: (props: { node: TreeNode }) => unknown;
  trailing?: (props: { node: TreeNode }) => unknown;
}>();
const emit = defineEmits<{
  focusChange: [id: string | undefined];
  open: [node: TreeNode, event: MouseEvent | KeyboardEvent];
  check: [node: TreeNode, checked: boolean, event: Event];
  contextmenu: [
    node: TreeNode | undefined,
    event: MouseEvent | KeyboardEvent,
    anchor?: ContextMenuAnchor,
  ];
  action: [action: TreeAction, node: TreeNode];
  drop: [payload: { sourceId: string; targetId: string; position: "before" | "after" | "inside" }];
}>();
const element = ref<HTMLElement>();
const viewport = ref<HTMLElement>();
const measuredHeight = ref(0);
const scrollTop = ref(0);
const hovering = ref(false);
const dragging = ref(false);
const scrolling = ref(false);
const draggingId = ref<string>();
const dropTarget = ref<{ id: string; position: "before" | "after" | "inside" }>();

function onRowDragStart(id: string, event: DragEvent) {
  if (!props.draggable) return;
  draggingId.value = id;
  if (event.dataTransfer) {
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", id);
  }
}

function onRowDragOver(row: { node: TreeNode }, event: DragEvent) {
  if (!props.draggable || !draggingId.value || draggingId.value === row.node.id) return;
  event.preventDefault();
  if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
  const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
  const y = event.clientY - rect.top;
  const ratio = y / rect.height;
  const isFolder = Boolean(row.node.hasChildren || row.node.children);
  const position: "before" | "after" | "inside" =
    isFolder && ratio > 0.25 && ratio < 0.75 ? "inside" : ratio < 0.5 ? "before" : "after";
  dropTarget.value = { id: row.node.id, position };
}

function onRowDrop(row: { node: TreeNode }, event: DragEvent) {
  if (!props.draggable) return;
  event.preventDefault();
  const sourceId = draggingId.value || event.dataTransfer?.getData("text/plain");
  const target = dropTarget.value;
  draggingId.value = undefined;
  dropTarget.value = undefined;
  if (!sourceId || !target || sourceId === row.node.id) return;
  emit("drop", { sourceId, targetId: row.node.id, position: target.position });
}

function onRowDragEnd() {
  draggingId.value = undefined;
  dropTarget.value = undefined;
}
let scrollTimer: ReturnType<typeof setTimeout>;
let resizeObserver: ResizeObserver | undefined;
const instanceId = useId();
const rowId = (id: string) => `${instanceId}-${encodeURIComponent(id)}`;
const isAutoHeight = computed(() => props.height === "auto");
const tree = useTree(
  props,
  expanded,
  selected,
  element,
  reveal,
  (id) => emit("focusChange", id),
  (node, event) => emit("open", node, event),
);
const { rows, focused, activeGuides, expandedSet } = tree;
const hasBranches = computed(() =>
  props.nodes.some((node) => node.hasChildren || node.children !== undefined),
);
const selectedSet = computed(() => new Set(selected.value));
const totalHeight = computed(() => rows.value.length * 22);
const viewHeight = computed(() =>
  typeof props.height === "number"
    ? props.height
    : isAutoHeight.value
      ? totalHeight.value
      : measuredHeight.value,
);
function setScroll(top: number) {
  if (isAutoHeight.value) return;
  const bounded = Math.max(0, Math.min(Math.max(0, totalHeight.value - viewHeight.value), top));
  scrollTop.value = bounded;
  if (viewport.value) viewport.value.scrollTop = bounded;
}
function reveal(index: number) {
  if (index < 0 || isAutoHeight.value) return;
  const top = index * 22;
  if (top < scrollTop.value) setScroll(top);
  else if (top + 22 > scrollTop.value + viewHeight.value) setScroll(top + 22 - viewHeight.value);
}
const first = computed(() => (isAutoHeight.value ? 0 : Math.max(0, Math.floor(scrollTop.value / 22) - 1)));
const renderedRows = computed(() =>
  isAutoHeight.value
    ? rows.value
    : rows.value.slice(first.value, Math.ceil((scrollTop.value + viewHeight.value) / 22) + 1),
);
const hasScrollbar = computed(() => !isAutoHeight.value && totalHeight.value > viewHeight.value);
const thumbHeight = computed(() =>
  Math.max(20, Math.floor((viewHeight.value * viewHeight.value) / totalHeight.value)),
);
const thumbRatio = computed(
  () => (viewHeight.value - thumbHeight.value) / (totalHeight.value - viewHeight.value),
);
const thumbTop = computed(() => Math.round(scrollTop.value * thumbRatio.value));
const activeDescendant = computed(() =>
  renderedRows.value.some((row) => row.node.id === focused.value)
    ? rowId(focused.value!)
    : undefined,
);
watch(totalHeight, () => nextTick(() => setScroll(scrollTop.value)));
watch(viewHeight, () => nextTick(() => {
  setScroll(scrollTop.value);
  if (element.value?.contains(document.activeElement)) {
    reveal(rows.value.findIndex((row) => row.node.id === focused.value));
  }
}));
onMounted(() => {
  if (props.height !== undefined) return;
  const el = element.value;
  if (!el) return;
  const measure = () => {
    measuredHeight.value = el.clientHeight;
  };
  measure();
  resizeObserver = new ResizeObserver(measure);
  resizeObserver.observe(el);
});

let contextKeyDown = false;
function keyup(event: KeyboardEvent) {
  contextKeyDown = false;
  if (!isContextMenuKey(event)) return;
  event.preventDefault();
  event.stopPropagation();
  const item = rows.value.find((row) => row.node.id === focused.value)?.node;
  const anchor = focused.value
    ? document.getElementById(rowId(focused.value)) || element.value
    : element.value;
  emit("contextmenu", item, event, anchor);
}
function contextmenu(event: MouseEvent) {
  if (contextKeyDown) return;
  const id = (event.target as HTMLElement).closest<HTMLElement>(".vc-tree-row")?.dataset.id;
  tree.focus(id);
  const item = rows.value.find((row) => row.node.id === focused.value)?.node;
  emit("contextmenu", item, event, event);
}
let focusingFromPointer = false;
function onMouseDown(event: MouseEvent) {
  const target = event.target as HTMLElement;
  const control = target.closest(
    "button, input, textarea, select, a[href], [contenteditable], [tabindex]",
  );
  if (control && control !== element.value) return;
  focusingFromPointer = true;
  element.value?.focus({ preventScroll: true });
  focusingFromPointer = false;
}
function focusInitialRow() {
  if (focusingFromPointer) return;
  if (rows.value.some((row) => row.node.id === focused.value)) {
    tree.focus(focused.value, true);
    return;
  }
  const selected = rows.value.find((row) => selectedSet.value.has(row.node.id));
  tree.focus(selected?.node.id ?? rows.value[0]?.node.id, true);
}
function keydown(event: KeyboardEvent) {
  contextKeyDown = isContextMenuKey(event);
  if (contextKeyDown) {
    event.preventDefault();
    event.stopPropagation();
    return;
  }
  if (
    event.key === "Tab" &&
    !event.shiftKey &&
    !event.altKey &&
    !event.ctrlKey &&
    !event.metaKey &&
    focused.value
  ) {
    const row = document.getElementById(rowId(focused.value));
    const action = row?.querySelector<HTMLElement>(".actions button:not(:disabled)");
    if (action) {
      event.preventDefault();
      event.stopPropagation();
      action.focus();
      return;
    }
  }
  tree.keydown(event, scrollTop.value, viewHeight.value, setScroll);
}

function scroll() {
  scrollTop.value = viewport.value?.scrollTop ?? 0;
  scrolling.value = true;
  clearTimeout(scrollTimer);
  scrollTimer = setTimeout(() => {
    scrolling.value = false;
  }, 500);
}
function wheel(event: WheelEvent) {
  if (isAutoHeight.value || event.ctrlKey) return;
  const normalized = new StandardWheelEvent(event as unknown as IMouseWheelEvent);
  let deltaY = normalized.deltaY;
  if (Math.abs(normalized.deltaX) > Math.abs(deltaY)) deltaY = 0;
  if (!navigator.platform.includes("Mac") && event.shiftKey) deltaY = 0;
  if (event.altKey) deltaY *= 5;
  const delta = 50 * deltaY;
  const previous = scrollTop.value;
  setScroll(previous - (delta < 0 ? Math.floor(delta) : Math.ceil(delta)));
  if (hasScrollbar.value || previous !== scrollTop.value) {
    event.preventDefault();
    event.stopPropagation();
  }
}
function scrollbarDown(event: PointerEvent) {
  if (event.button !== 0) return;
  event.preventDefault();
  const track = event.currentTarget as HTMLElement;
  const onThumb = (event.target as HTMLElement).classList.contains("vc-tree-thumb");
  if (!onThumb)
    setScroll(
      (event.clientY - track.getBoundingClientRect().top - thumbHeight.value / 2) /
        thumbRatio.value,
    );
  const start = event.clientY,
    sliderPosition = thumbTop.value;
  dragging.value = true;
  track.setPointerCapture(event.pointerId);
  const move = (e: PointerEvent) =>
    setScroll(Math.round((sliderPosition + e.clientY - start) / thumbRatio.value));
  const up = () => {
    dragging.value = false;
    track.removeEventListener("pointermove", move);
    track.removeEventListener("pointerup", up);
    track.removeEventListener("lostpointercapture", up);
  };
  track.addEventListener("pointermove", move);
  track.addEventListener("pointerup", up);
  track.addEventListener("lostpointercapture", up);
}
function focus(id?: string) {
  if (id) tree.focus(id, true);
  element.value?.focus();
}
defineExpose({
  focus,
  reveal: (id: string) => reveal(rows.value.findIndex((row) => row.node.id === id)),
  collapseAll: () => {
    expanded.value = [];
    selected.value = [];
    tree.focus();
  },
});
onBeforeUnmount(() => {
  clearTimeout(scrollTimer);
  resizeObserver?.disconnect();
});
</script>

<template>
  <div class="vc-tree-root" :class="{ 'vc-tree-auto': isAutoHeight }">
    <div
      ref="element"
      class="vc-tree"
      :class="{ 'element-focused': focused }"
      role="tree"
      tabindex="0"
      :style="typeof height === 'number' ? { height: `${height}px` } : undefined"
      :aria-label="ariaLabel"
      :aria-multiselectable="multiple || undefined"
      :aria-activedescendant="activeDescendant"
      @focus="focusInitialRow"
      @blur="contextKeyDown = false"
      @mouseenter="hovering = true"
      @mouseleave="hovering = false"
      @keydown.self="keydown"
      @keyup.self="keyup"
      @contextmenu="contextmenu"
      @mousedown="onMouseDown"
      @wheel="wheel"
    >
      <div ref="viewport" class="vc-tree-viewport" @scroll="scroll" @click.self="tree.blank()">
        <div
          class="vc-tree-rows"
          :style="{ height: `${totalHeight}px` }"
          @click.self="tree.blank()"
        >
          <div
            v-for="(row, i) in renderedRows"
            :id="rowId(row.node.id)"
            :key="row.node.id"
            :data-id="row.node.id"
            class="vc-tree-row"
            :class="{
              focused: focused === row.node.id,
              selected: selectedSet.has(row.node.id),
              group: row.node.kind === 'group',
              disabled: row.node.disabled,
              'drag-before': dropTarget?.id === row.node.id && dropTarget.position === 'before',
              'drag-after': dropTarget?.id === row.node.id && dropTarget.position === 'after',
              'drag-inside': dropTarget?.id === row.node.id && dropTarget.position === 'inside',
            }"
            :style="{
              top: `${(first + i) * 22}px`,
              height: '22px',
              lineHeight: '22px',
            }"
            :role="row.node.role ?? 'treeitem'"
            :aria-label="
              row.node.ariaLabel ??
              [
                row.compressedNodes
                  ? row.compressedNodes.map((part) => part.label).join('/')
                  : row.node.label,
                row.node.description,
                row.node.decoration?.tooltip,
                row.node.actions?.length ? 'has actions' : undefined,
              ]
                .filter(Boolean)
                .join(', ')
            "
            :aria-level="row.depth"
            :aria-posinset="row.position"
            :aria-setsize="row.setSize"
            :aria-selected="selectedSet.has(row.node.id)"
            :aria-disabled="row.node.disabled || undefined"
            :aria-expanded="
              row.node.hasChildren || row.node.children?.length
                ? expandedSet.has(row.node.id) &&
                  !(row.node.hasChildren && row.node.children === undefined)
                : undefined
            "
            :draggable="props.draggable"
            @dragstart="onRowDragStart(row.node.id, $event)"
            @dragover="onRowDragOver(row, $event)"
            @drop="onRowDrop(row, $event)"
            @dragend="onRowDragEnd"
            @click="
              tree.click(
                row,
                $event,
                ($event.target as HTMLElement).closest('.vc-tree-twistie') !== null,
              )
            "
          >
            <div class="vc-tree-row-inner">
              <div
                class="vc-tree-indent"
                :style="{ width: `${(row.depth - 1) * 8}px` }"
                aria-hidden="true"
              >
                <div
                  v-for="ancestor in row.ancestors"
                  :key="ancestor"
                  class="vc-tree-indent-guide"
                  style="width: 8px"
                  :class="{ active: activeGuides.has(ancestor) }"
                />
              </div>
              <div
                v-if="hasBranches"
                class="vc-tree-twistie"
                :class="{
                  collapsed:
                    !row.node.loading &&
                    (!expandedSet.has(row.node.id) ||
                      (row.node.hasChildren && row.node.children === undefined)),
                }"
                :style="{ paddingLeft: `${(row.depth - 1) * 8}px` }"
                aria-hidden="true"
              >
                <span
                  v-if="row.node.loading"
                  class="i-codicon-loading vc-twistie-loading"
                />
                <span
                  v-else-if="row.node.hasChildren || row.node.children?.length"
                  class="i-codicon-chevron-down vc-twistie-icon"
                />
              </div>
              <div v-else style="width: 8px; flex-shrink: 0" aria-hidden="true" />
              <div class="vc-tree-contents">
                <div
                  class="vc-tree-label-container vc-tree-resource"
                  :class="{
                    strikethrough: row.node.decoration?.strikethrough,
                    faded: row.node.decoration?.faded,
                  }"
                  :data-decoration="row.node.decoration?.badge"
                  :title="row.node.decoration?.tooltip ?? [row.compressedNodes ? row.compressedNodes.map((part) => part.label).join('/') : row.node.label, row.node.description].filter(Boolean).join('\n')"
                  :style="
                    { '--vc-decoration-color': row.node.decoration?.color, '--vc-badge-color': row.node.decoration?.badgeColor }
                  "
                >
                  <input
                    v-if="row.node.checkbox"
                    type="checkbox"
                    class="vc-tree-checkbox"
                    :checked="row.node.checkbox.checked"
                    :disabled="row.node.checkbox.disabled"
                    :title="row.node.checkbox.tooltip"
                    :aria-label="row.node.checkbox.ariaLabel ?? row.node.label"
                    @click.stop
                    @change="emit('check', row.node, ($event.target as HTMLInputElement).checked, $event)"
                  />
                  <slot name="icon" :node="row.node" :expanded="expandedSet.has(row.node.id)">
                    <span
                      v-if="row.node.icon !== '' && (row.node.icon || row.node.kind !== 'group')"
                      class="vc-tree-node-icon"
                      :class="
                        row.node.icon?.startsWith('i-')
                          ? row.node.icon
                          : `i-codicon-${row.node.icon || (row.node.hasChildren || row.node.children ? 'folder' : 'file')}`
                      "
                      aria-hidden="true"
                    />
                  </slot>
                  <slot name="label" :node="row.node" :compressed-nodes="row.compressedNodes">
                    <a v-if="!row.compressedNodes" class="vc-tree-label">{{ row.node.label }}</a>
                    <span v-else class="vc-tree-label vc-tree-compressed-label">
                      <template v-for="(part, idx) in row.compressedNodes" :key="part.id">
                        <span v-if="idx > 0" class="vc-tree-compressed-separator" aria-hidden="true">/</span>
                        <a class="vc-tree-compressed-part">{{ part.label }}</a>
                      </template>
                    </span>
                  </slot>
                  <span v-if="row.node.description" class="vc-tree-description">{{
                    row.node.description
                  }}</span>
                  <div
                    v-if="$slots.actions && row.node.actions?.length"
                    class="actions"
                    @pointerdown.stop
                    @mousedown.stop
                    @keydown.stop
                  >
                    <slot name="actions" :node="row.node" />
                  </div>
                  <TreeActions
                    v-else-if="row.node.actions?.length"
                    :actions="row.node.actions"
                    :label="row.node.label"
                    @action="emit('action', $event, row.node)"
                    @cancel="focus(row.node.id)"
                  />
                  <div v-if="$slots.trailing" class="vc-tree-trailing">
                    <slot name="trailing" :node="row.node" />
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
      <div
        v-if="hasScrollbar"
        class="vc-tree-scrollbar"
        :class="{ visible: hovering || dragging || scrolling }"
        @pointerdown="scrollbarDown"
      >
        <div
          class="vc-tree-thumb"
          :class="{ active: dragging }"
          :style="{ height: `${thumbHeight}px`, top: `${thumbTop}px` }"
        />
      </div>
      <div v-if="scrollTop > 0" class="vc-tree-shadow" />
      <div v-if="scrollTop > 0" class="vc-tree-shadow vc-tree-shadow-corner" />
    </div>
  </div>
</template>

<style src="./tree.css" />
