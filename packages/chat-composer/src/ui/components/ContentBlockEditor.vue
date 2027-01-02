<script setup lang="ts">
import { ChatInlineBlockSlot } from "@harness/chat-transcript/ui";
import { ContentBlock, TextBlock } from "@harness/llm";
import type { SessionId } from "@harness/session-manager/types";
import { nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";
import {
  getInlineLogicalLength,
  getInlineLogicalText,
  isPlainTextBlock,
  normalizeInlineBlocks,
  spliceInlineBlocks,
} from "../blocks.ts";
import { type ComposerSelection } from "../slots.ts";

const props = defineProps<{
  readonly modelValue: readonly ContentBlock[];
  readonly selection?: ComposerSelection;
  readonly sessionId?: SessionId;
  readonly placeholder?: string;
  readonly ariaLabel?: string;
  readonly ariaControls?: string;
  readonly ariaActiveDescendant?: string;
  readonly ariaDescribedBy?: string;
  readonly title?: string;
}>();

const emit = defineEmits<{
  "update:modelValue": [blocks: ContentBlock[]];
  "update:selection": [selection: ComposerSelection | undefined];
  compositionstart: [event: CompositionEvent];
  compositionend: [event: CompositionEvent];
  keydown: [event: KeyboardEvent];
  paste: [event: ClipboardEvent];
  blur: [event: FocusEvent];
  focus: [event: FocusEvent];
}>();

const editorEl = ref<HTMLElement>();
const renderVersion = ref(0);
const renderedBlocks = shallowRef<readonly ContentBlock[]>(props.modelValue);
const isComposing = ref(false);
let lastBlocks: readonly ContentBlock[] = props.modelValue;
let lastSelection: ComposerSelection | undefined = props.selection;

function isChip(node: Node): node is HTMLElement {
  return node instanceof HTMLElement && node.dataset.blockIndex !== undefined;
}

function sameSelection(a?: ComposerSelection, b?: ComposerSelection): boolean {
  return a === b || (!!a && !!b && a.start === b.start && a.end === b.end);
}

function sameBlocks(a: readonly ContentBlock[], b: readonly ContentBlock[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const left = a[i]!;
    const right = b[i]!;
    if (left === right) continue;
    if (isPlainTextBlock(left) && isPlainTextBlock(right) && left.text === right.text) continue;
    return false;
  }
  return true;
}

function nodeLength(node: Node): number {
  if (isChip(node) || node instanceof HTMLBRElement) return 1;
  if (node.nodeType === Node.TEXT_NODE) return node.textContent?.length ?? 0;
  let len = 0;
  for (const child of node.childNodes) len += nodeLength(child);
  return len;
}

function readBlocksFromDom(): ContentBlock[] {
  const root = editorEl.value;
  if (!root) return [];
  const blocks: ContentBlock[] = [];
  const visit = (node: Node) => {
    if (isChip(node)) {
      const original = renderedBlocks.value[Number(node.dataset.blockIndex)];
      if (original) blocks.push(original);
    } else if (node.nodeType === Node.TEXT_NODE) {
      if (node.textContent) blocks.push(TextBlock.create({ text: node.textContent }));
    } else if (node instanceof HTMLBRElement) {
      blocks.push(TextBlock.create({ text: "\n" }));
    } else if (node instanceof HTMLElement) {
      const isLine = node !== root && (node.tagName === "DIV" || node.tagName === "P");
      const last = blocks.at(-1);
      if (isLine && blocks.length && (!last || !isPlainTextBlock(last) || !last.text.endsWith("\n"))) {
        blocks.push(TextBlock.create({ text: "\n" }));
      }
      for (const child of node.childNodes) visit(child);
    }
  };
  for (const child of root.childNodes) visit(child);
  return normalizeInlineBlocks(blocks);
}

function resolveOffset(root: Node, target: Node, offset: number): number {
  let total = 0;
  const walk = (node: Node): boolean => {
    if (node === target) {
      if (node.nodeType === Node.TEXT_NODE) {
        total += Math.min(offset, node.textContent?.length ?? 0);
      } else {
        for (let i = 0; i < Math.min(offset, node.childNodes.length); i++) {
          total += nodeLength(node.childNodes[i]!);
        }
      }
      return true;
    }
    if (isChip(node)) {
      if (node.contains(target)) {
        total += 1;
        return true;
      }
      total += 1;
      return false;
    }
    if (node.nodeType === Node.TEXT_NODE || node instanceof HTMLBRElement) {
      total += nodeLength(node);
      return false;
    }
    for (const child of node.childNodes) {
      if (walk(child)) return true;
    }
    return false;
  };
  walk(root);
  return total;
}

function resolvePoint(root: Node, offset: number): { node: Node; offset: number } {
  let remaining = Math.max(0, offset);
  const walk = (node: Node): { node: Node; offset: number } | null => {
    if (isChip(node) || node instanceof HTMLBRElement) {
      const parent = node.parentNode;
      if (!parent) return null;
      const idx = Array.prototype.indexOf.call(parent.childNodes, node);
      if (remaining === 0) return { node: parent, offset: idx };
      if (isChip(node) && remaining === 1) return { node: parent, offset: idx + 1 };
      remaining -= 1;
      return null;
    }
    if (node.nodeType === Node.TEXT_NODE) {
      const len = node.textContent?.length ?? 0;
      if (len === 0) return null;
      if (remaining <= len) return { node, offset: remaining };
      remaining -= len;
      return null;
    }
    for (const child of node.childNodes) {
      const found = walk(child);
      if (found) return found;
    }
    return null;
  };
  return walk(root) ?? { node: root, offset: root.childNodes.length };
}

function readDomSelection(): ComposerSelection | undefined {
  const root = editorEl.value;
  const sel = window.getSelection();
  if (!root || !sel?.rangeCount) return undefined;
  const range = sel.getRangeAt(0);
  if (!root.contains(range.startContainer) || !root.contains(range.endContainer)) return undefined;
  const a = resolveOffset(root, range.startContainer, range.startOffset);
  const b = resolveOffset(root, range.endContainer, range.endOffset);
  return { start: Math.min(a, b), end: Math.max(a, b) };
}

function applyDomSelection(target: ComposerSelection) {
  const root = editorEl.value;
  const sel = window.getSelection();
  if (!root || !sel) return;
  const max = getInlineLogicalLength(props.modelValue);
  const start = resolvePoint(root, Math.min(target.start, max));
  const end = resolvePoint(root, Math.min(target.end, max));
  const range = document.createRange();
  range.setStart(start.node, start.offset);
  range.setEnd(end.node, end.offset);
  sel.removeAllRanges();
  sel.addRange(range);
}

function rebuild(next: readonly ContentBlock[], nextSel?: ComposerSelection) {
  renderedBlocks.value = next;
  renderVersion.value += 1;
  void nextTick(() => {
    editorEl.value?.focus({ preventScroll: true });
    if (nextSel) applyDomSelection(nextSel);
  });
}

watch(
  () => props.modelValue,
  (next) => {
    if (sameBlocks(next, lastBlocks)) return;
    lastBlocks = next;
    rebuild(next, props.selection);
  },
);

watch(
  () => props.selection,
  (next) => {
    if (sameSelection(next, lastSelection)) return;
    lastSelection = next;
    if (!next || sameSelection(next, readDomSelection())) return;
    void nextTick(() => applyDomSelection(next));
  },
);

function emitDomBlocks() {
  const prevChipCount = renderedBlocks.value.filter((b) => !isPlainTextBlock(b)).length;
  const next = readBlocksFromDom();
  const nextChipCount = next.filter((b) => !isPlainTextBlock(b)).length;
  lastBlocks = next;
  emit("update:modelValue", next);
  if (next.length === 0 || nextChipCount !== prevChipCount) {
    rebuild(next, lastSelection);
  }
}

function onSelectionChange() {
  if (isComposing.value || !editorEl.value?.contains(document.activeElement)) return;
  const next = readDomSelection();
  if (sameSelection(next, lastSelection)) return;
  lastSelection = next;
  emit("update:selection", next);
}

function onCompositionEnd(event: CompositionEvent) {
  isComposing.value = false;
  emitDomBlocks();
  emit("compositionend", event);
}

function onKeydown(event: KeyboardEvent) {
  emit("keydown", event);
  if (event.defaultPrevented || isComposing.value || event.isComposing || event.keyCode === 229) return;
  if (event.key !== "Backspace" && event.key !== "Delete") return;
  const sel = readDomSelection();
  if (!sel || sel.start !== sel.end) return;
  const target = event.key === "Backspace" ? sel.start - 1 : sel.start;
  if (getInlineLogicalText(props.modelValue)[target] !== "\uFFFC") return;
  event.preventDefault();
  const nextBlocks = spliceInlineBlocks(props.modelValue, target, target + 1, []);
  const nextSel = { start: target, end: target };
  lastBlocks = nextBlocks;
  lastSelection = nextSel;
  emit("update:modelValue", nextBlocks);
  emit("update:selection", nextSel);
  rebuild(nextBlocks, nextSel);
}

function onPaste(event: ClipboardEvent) {
  emit("paste", event);
  if (event.defaultPrevented) return;
  const plain = event.clipboardData?.getData("text/plain");
  if (plain === undefined) return;
  event.preventDefault();
  document.execCommand("insertText", false, plain);
}

function focus(options?: { atEnd?: boolean }) {
  const root = editorEl.value;
  if (!root) return;
  root.focus({ preventScroll: options?.atEnd });
  if (options?.atEnd && document.activeElement === root) {
    const end = getInlineLogicalLength(props.modelValue);
    applyDomSelection({ start: end, end });
  }
}

onMounted(() => document.addEventListener("selectionchange", onSelectionChange));
onBeforeUnmount(() => document.removeEventListener("selectionchange", onSelectionChange));

defineExpose({ el: editorEl, focus });
</script>

<template>
  <div
    :key="renderVersion"
    ref="editorEl"
    class="block-editor"
    contenteditable="true"
    role="textbox"
    aria-multiline="true"
    aria-autocomplete="list"
    :aria-label="ariaLabel"
    :aria-controls="ariaControls"
    :aria-activedescendant="ariaActiveDescendant"
    :aria-describedby="ariaDescribedBy"
    :data-placeholder="placeholder"
    :data-empty="(!isComposing && modelValue.length === 0) || undefined"
    :title="title"
    @input="!isComposing && emitDomBlocks()"
    @compositionstart="isComposing = true; emit('compositionstart', $event)"
    @compositionend="onCompositionEnd"
    @keydown="onKeydown"
    @paste="onPaste"
    @focus="emit('focus', $event)"
    @blur="emit('blur', $event)"
  >
    <template v-for="(block, index) in renderedBlocks" :key="`${renderVersion}:${index}`">
      <template v-if="isPlainTextBlock(block)">{{ block.text }}</template>
      <span
        v-else
        class="inline-block-chip"
        contenteditable="false"
        :data-block-index="index"
      >
        <ChatInlineBlockSlot :block="block" :session-id="sessionId">
          <span class="inline-block-fallback">{{ block instanceof TextBlock ? block.text : "" }}</span>
        </ChatInlineBlockSlot>
      </span>
    </template>
  </div>
</template>

<style scoped>
.block-editor {
  display: block;
  width: 100%;
  min-height: 60px;
  max-height: min(28cqh, 180px);
  overflow-y: auto;
  padding: 8px 10px;
  border: 0;
  outline: none;
  background: transparent;
  color: inherit;
  font-size: 13px;
  line-height: 1.6;
  white-space: pre-wrap;
  word-break: break-word;
  overflow-wrap: anywhere;
  cursor: text;
}

.block-editor[data-empty="true"]::before {
  content: attr(data-placeholder);
  color: var(--muted);
  pointer-events: none;
}

.inline-block-chip {
  display: inline-flex;
  align-items: center;
  vertical-align: -1px;
  user-select: all;
}

.inline-block-fallback {
  display: inline;
}
</style>
