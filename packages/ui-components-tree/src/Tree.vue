<!--
  UI reference skill: vscode-ui
  Reference revision: 4378eb0b965339a354d357fcb5ae33d2e10bf20e
  Reference components: TreeView, IconLabel
  Adaptation: Virtualized and content-height trees with lazy and compact branches.
-->
<script setup lang="ts">
import { computed, nextTick, ref, useId, onBeforeUnmount, type AriaAttributes } from "vue";
import { isBranch, rowHeight, rowLabel } from "./internal/row";
import { useTreeDrag, type TreeDrop } from "./internal/useTreeDrag";
import { useTreeDomFocus } from "./internal/useTreeDomFocus";
import { useTreeViewport } from "./internal/useTreeViewport";
import { useTree } from "./useTree";
import type { TreeNode, TreeRow, TreeAction, TreeMatch, ContextMenuAnchor } from "./types";
import TreeFind from "./TreeFind.vue";
import TreeLabel from "./TreeLabel.vue";
import TreeActions from "./TreeActions.vue";
import { hasSelectionModifier, isContextMenuKey, isFindKey } from "./internal/keyboard";
import { StandardWheelEvent, type IMouseWheelEvent } from "./internal/standardWheelEvent";

const props = withDefaults(
  defineProps<{
    nodes: readonly TreeNode[];
    ariaLabel?: string;
    height?: number | "auto";
    stickyScroll?: boolean;
    stickyScrollMaxItemCount?: number;
    indent?: number;
    renderIndentGuides?: "none" | "onHover" | "always";
    multiple?: boolean;
    expandOnLabel?: boolean;
    compactFolders?: boolean;
    draggable?: boolean;
  }>(),
  { ariaLabel: "Tree", multiple: true, stickyScroll: true, expandOnLabel: false, compactFolders: false, draggable: false },
);
const expanded = defineModel<string[]>("expandedIds", { default: () => [] });
const selected = defineModel<string[]>("selectedIds", { default: () => [] });
defineSlots<{
  icon?: (props: { node: TreeNode; expanded: boolean }) => unknown;
  label?: (props: { node: TreeNode; compressedNodes?: readonly TreeNode[]; matches?: readonly TreeMatch[] }) => unknown;
  actions?: (props: { node: TreeNode }) => unknown;
  trailing?: (props: { node: TreeNode }) => unknown;
}>();
const emit = defineEmits<{
  focusChange: [id: string | undefined];
  focusBoundary: [edge: "first" | "last"];
  open: [node: TreeNode, event: MouseEvent | KeyboardEvent];
  check: [node: TreeNode, checked: boolean, event: Event];
  contextmenu: [
    node: TreeNode | undefined,
    event: MouseEvent | KeyboardEvent,
    anchor?: ContextMenuAnchor,
  ];
  action: [action: TreeAction, node: TreeNode];
  drop: [payload: TreeDrop];
}>();
const element = ref<HTMLElement>();
const viewport = ref<HTMLElement>();
const hovering = ref(false);
const dragging = ref(false);
const scrolling = ref(false);
let scrollTimer: ReturnType<typeof setTimeout>;
const instanceId = useId();
const rowId = (id: string) => `${instanceId}-${encodeURIComponent(id)}`;
const tree = useTree(
  props,
  expanded,
  selected,
  element,
  (index) => reveal(index),
  (id) => emit("focusChange", id),
  (node, event) => emit("open", node, event),
);
const drag = useTreeDrag(props, tree, payload => emit("drop", payload));
const { dropTarget } = drag;
const { find, result, rows, focused, activeGuides, expandedSet, selectedSet, indexOf } = tree;
const findWidget = ref<InstanceType<typeof TreeFind>>();
const findHeight = computed(() => find.open ? 30 : 0);
function returnFocus() {
  void nextTick(() => focus());
}
const indent = computed(() => Math.min(40, Math.max(4, props.indent ?? 8)));
const {
  isAutoHeight, totalHeight, viewHeight, scrollTop, sticky, stickyHeight, setScroll, reveal, renderedRows,
} = useTreeViewport(props, viewport, rows, indexOf, focused, findHeight);
const { focus, focusContainer, focusInitialRow, onMouseDown, rowElement, tabToControl, stickyTabStop, moveStickyFocus } =
  useTreeDomFocus(element, tree, rowId, sticky);
const hasScrollbar = computed(() => !isAutoHeight.value && viewHeight.value > 1 && totalHeight.value > viewHeight.value);
const thumbHeight = computed(() =>
  Math.min(viewHeight.value - 1, Math.max(20, Math.floor(viewHeight.value ** 2 / totalHeight.value))),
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

function onRowClick(row: TreeRow, event: MouseEvent) {
  const target = event.target as Element;
  if (event.button === 1 && (isBranch(row.node) || target.closest("button, input, textarea, select, a[href], [contenteditable], .actions"))) return;
  const twistie = !!target.closest(".vc-tree-twistie");
  const id = row.node.id;
  if (sticky.value.has(id) && !(props.multiple && (event.shiftKey || hasSelectionModifier(event)))) {
    reveal(indexOf(id));
    if (!twistie) {
      tree.select(id);
      return;
    }
  }
  tree.click(row, event, twistie);
}

let contextKeyDown = false;
async function keyup(event: KeyboardEvent) {
  const requested = contextKeyDown;
  contextKeyDown = false;
  if (!requested || !isContextMenuKey(event)) return;
  event.preventDefault();
  event.stopPropagation();
  const id = focused.value;
  if (id !== undefined && !rowElement(id)) {
    reveal(indexOf(id));
    await nextTick();
    if (focused.value !== id || !element.value?.matches(":focus-within")) return;
  }
  const item = rows.value[indexOf(id)]?.node;
  const anchor = id === undefined ? element.value : rowElement(id) ?? element.value;
  emit("contextmenu", item, event, anchor);
}
function contextmenu(event: MouseEvent) {
  if (contextKeyDown) {
    event.preventDefault();
    event.stopPropagation();
    return;
  }
  const id = (event.target as HTMLElement).closest<HTMLElement>(".vc-tree-row")?.dataset.id;
  tree.focus(id);
  const item = rows.value[indexOf(focused.value)]?.node;
  emit("contextmenu", item, event, event);
}
function controlKeydown(event: KeyboardEvent, id: string) {
  if (event.key !== "Escape" || event.isComposing || event.keyCode === 229) return;
  event.preventDefault();
  event.stopPropagation();
  focus(id);
}
function keydown(event: KeyboardEvent) {
  if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
  if (isFindKey(event) || (find.open && event.key === "Escape")) {
    event.preventDefault();
    event.stopPropagation();
    if (event.key === "Escape") findWidget.value?.close();
    else findWidget.value?.show();
    return;
  }
  contextKeyDown = isContextMenuKey(event);
  if (contextKeyDown) {
    event.preventDefault();
    event.stopPropagation();
    return;
  }
  if (!event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey) {
    const id = focused.value;
    const onSticky = event.target !== element.value && id !== undefined;
    if ((onSticky && moveStickyFocus(id, event.key)) ||
        (!onSticky && event.key === "Tab" && tabToControl())) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (!find.open && !onSticky) {
      const index = indexOf(id);
      if (event.key === "ArrowUp" && index === 0) emit("focusBoundary", "first");
      if (event.key === "ArrowDown" && index >= 0 && index === rows.value.length - 1)
        emit("focusBoundary", "last");
    }
  }
  tree.keydown(event, scrollTop.value, viewHeight.value, setScroll, stickyHeight.value);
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
defineExpose({
  focus,
  setFocusedId: (id?: string) => tree.focus(id),
  focusEdge: (edge: "first" | "last") => focus(rows.value.at(edge === "first" ? 0 : -1)?.node.id),
  reveal: (id: string) => reveal(indexOf(id)),
  closeFind: () => findWidget.value?.close(false),
  collapseAll: () => {
    findWidget.value?.close(false);
    expanded.value = [];
    tree.blank();
  },
});
onBeforeUnmount(() => {
  clearTimeout(scrollTimer);
});
</script>

<template>
  <div
    class="vc-tree-root"
    :class="{ 'vc-tree-auto': isAutoHeight }"
    :style="{
      height: typeof height === 'number' ? `${height}px` : undefined,
      '--vc-tree-find-height': `${findHeight}px`,
    }"
  >
    <TreeFind
      ref="findWidget"
      v-model:open="find.open"
      v-model:pattern="find.pattern"
      v-model:filter="find.filter"
      v-model:fuzzy="find.fuzzy"
      :count="result?.matches.size ?? 0"
      @return-focus="returnFocus"
    />
    <div
      ref="element"
      class="vc-tree"
      :class="{ 'element-focused': focused, always: renderIndentGuides === 'always' }"
      role="tree"
      tabindex="0"
      :style="{
        '--vc-tree-row-height': `${rowHeight}px`,
        '--vc-tree-indent': `${indent}px`,
      }"
      :aria-label="ariaLabel"
      :aria-busy="$attrs['aria-busy'] as AriaAttributes['aria-busy']"
      :aria-multiselectable="multiple || undefined"
      :aria-activedescendant="activeDescendant"
      @focus="focusInitialRow"
      @blur="contextKeyDown = false; tree.resetTypeahead()"
      @mouseenter="hovering = true"
      @mouseleave="hovering = false"
      @keydown.self="keydown"
      @keyup.self="keyup"
      @contextmenu="contextmenu"
      @mousedown="onMouseDown"
      @wheel="wheel"
    >
      <div ref="viewport" class="vc-tree-viewport" tabindex="-1" @focus="focusContainer" @scroll="scroll" @click.self="tree.blank()">
        <div
          class="vc-tree-rows"
          :style="{ height: `${totalHeight}px` }"
          @click.self="tree.blank()"
        >
          <div
            v-for="row in renderedRows"
            :id="rowId(row.node.id)"
            :key="row.node.id"
            :data-id="row.node.id"
            class="vc-tree-row"
            :class="{
              focused: focused === row.node.id,
              sticky: sticky.has(row.node.id),
              'sticky-last': sticky.has(row.node.id) && row.depth === sticky.size,
              selected: selectedSet.has(row.node.id),
              group: row.node.kind === 'group',
              disabled: row.node.disabled,
              'drag-before': dropTarget?.targetId === row.node.id && dropTarget.position === 'before',
              'drag-after': dropTarget?.targetId === row.node.id && dropTarget.position === 'after',
              'drag-inside': dropTarget?.targetId === row.node.id && dropTarget.position === 'inside',
            }"
            :style="{
              top: `${sticky.get(row.node.id) ?? indexOf(row.node.id) * rowHeight}px`,
              zIndex: sticky.has(row.node.id) ? sticky.size - row.depth + 1 : undefined,
            }"
            :role="row.node.role ?? 'treeitem'"
            :aria-label="
              row.node.ariaLabel ??
              [
                rowLabel(row),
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
            :aria-busy="row.node.loading || undefined"
            :aria-disabled="row.node.disabled || undefined"
            :aria-expanded="
              isBranch(row.node)
                ? expandedSet.has(row.node.id) &&
                  !(row.node.hasChildren && row.node.children === undefined)
                : undefined
            "
            :tabindex="sticky.has(row.node.id) ? (stickyTabStop === row.node.id ? 0 : -1) : undefined"
            @focus.self="tree.focus(row.node.id)"
            @blur.self="contextKeyDown = false"
            @keydown.self="keydown"
            @keyup.self="keyup"
            :draggable="props.draggable && !row.node.disabled"
            @dragstart="drag.start(row, $event)"
            @dragover="drag.over(row, $event)"
            @dragleave="drag.leave(row.node.id, $event)"
            @drop="drag.finish(row, $event)"
            @dragend="drag.end"
            @click="onRowClick(row, $event)"
            @auxclick.middle="onRowClick(row, $event)"
          >
            <div class="vc-tree-row-inner">
              <div
                v-if="row.depth > 1 && renderIndentGuides !== 'none'"
                class="vc-tree-indent"
                aria-hidden="true"
              >
                <div
                  v-for="ancestor in row.ancestors"
                  :key="ancestor"
                  class="vc-tree-indent-guide"
                  :class="{ active: activeGuides.has(ancestor) }"
                />
              </div>
              <div
                class="vc-tree-twistie"
                :class="{
                  compact: row.node.alignIconWithTwistie && !isBranch(row.node),
                  collapsed:
                    !row.node.loading &&
                    (!expandedSet.has(row.node.id) ||
                      (row.node.hasChildren && row.node.children === undefined)),
                }"
                :style="{ paddingLeft: `${8 + (row.depth - 1) * indent}px` }"
                aria-hidden="true"
              >
                <span
                  v-if="row.node.loading"
                  class="i-codicon-loading vc-twistie-loading"
                />
                <span
                  v-else-if="isBranch(row.node)"
                  class="i-codicon-chevron-down vc-twistie-icon"
                />
              </div>
              <div class="vc-tree-contents">
                <div
                  class="vc-tree-label-container vc-tree-resource"
                  :class="{
                    strikethrough: row.node.decoration?.strikethrough,
                    faded: row.node.decoration?.faded,
                  }"
                  :data-decoration="row.node.decoration?.badge"
                  :title="row.node.decoration?.tooltip ?? [rowLabel(row), row.node.description].filter(Boolean).join('\n')"
                  :style="
                    { '--vc-decoration-color': row.node.decoration?.color, '--vc-badge-color': row.node.decoration?.badgeColor }
                  "
                >
                  <input
                    v-if="row.node.checkbox"
                    type="checkbox"
                    class="vc-tree-checkbox"
                    :tabindex="focused === row.node.id ? 0 : -1"
                    @focus="tree.focus(row.node.id)"
                    @keydown="controlKeydown($event, row.node.id)"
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
                  <slot
                    name="label"
                    :node="row.node"
                    :compressed-nodes="row.compressedNodes"
                    :matches="result?.matches.get(row.node.id)"
                  >
                    <TreeLabel
                      v-if="!row.compressedNodes || result?.matches.has(row.node.id)"
                      :label="rowLabel(row)"
                      :matches="result?.matches.get(row.node.id)"
                    />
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
                    @focusin="tree.focus(row.node.id)"
                    @click.stop
                    @keydown.stop="controlKeydown($event, row.node.id)"
                  >
                    <slot name="actions" :node="row.node" />
                  </div>
                  <TreeActions
                    v-else-if="row.node.actions?.length"
                    :actions="row.node.actions"
                    :tabbable="focused === row.node.id"
                    @focusin="tree.focus(row.node.id)"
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
      <div v-if="!isAutoHeight && scrollTop > 0 && !sticky.size" class="vc-tree-shadow" />
      <div v-if="!isAutoHeight && scrollTop > 0 && !sticky.size" class="vc-tree-shadow vc-tree-shadow-corner" />
    </div>
  </div>
</template>

<style src="./tree.css" />
