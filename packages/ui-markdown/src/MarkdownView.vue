<script lang="ts">
import { h } from "vue";
import {
  getMarkdown, MarkdownRender, MathBlockNode, MathInlineNode, LinkNode,
  parseMarkdownToStructure, setCustomComponents,
  type CodeBlockNodeProps, type MathBlockNodeProps, type MathInlineNodeProps, type LinkNodeProps,
} from "markstream-vue";
import MarkdownCodeBlock from "./MarkdownCodeBlock.vue";
import MarkdownTable from "./MarkdownTable.vue";
import MarkdownImage from "./MarkdownImage.vue";

const BUILTIN_COMPONENTS = {
  code_block: (props: { node: CodeBlockNodeProps["node"]; loading?: boolean }) =>
    h(MarkdownCodeBlock, {
      lang: props.node.diff ? "diff" : (props.node.language || ""),
      code: (props.node.diff ? props.node.raw : props.node.code) || "",
      complete: !props.loading && !props.node.loading,
    }),
  image: MarkdownImage,
  link: (props: LinkNodeProps) => h(LinkNode, { ...props, "aria-label": "" }),
  table: (props: any) => h(MarkdownTable, props),
  math_inline: (props: MathInlineNodeProps) => h(MathInlineNode, { ...props, "data-copy-math": props.node.raw }),
  math_block: (props: MathBlockNodeProps) => h(MathBlockNode, { ...props, "data-copy-math": props.node.raw }),
};

setCustomComponents("harness-markdown", BUILTIN_COMPONENTS);
</script>

<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useService } from "@harness/ui-di";
import { UiThemeService } from "@harness/ui-theme";
import { handleSanitizedCopy } from "./copySanitizer.ts";
import { MarkdownHighlighterService } from "./markdown.ts";
import { ensureMarkdownWorkers } from "./markdownWorkers.ts";
import { customMarkdownTags } from "./tags.ts";

ensureMarkdownWorkers();

const props = withDefaults(
  defineProps<{
    text: string;
    streaming?: boolean;
  }>(),
  { streaming: false },
);

const theme = useService(UiThemeService);
const md = getMarkdown("harness-markdown");
watch(
  () => ({ ...customMarkdownTags }),
  (extra) => setCustomComponents("harness-markdown", { ...BUILTIN_COMPONENTS, ...extra }),
  { immediate: true },
);
const isDark = computed(() => theme.theme.value === "dark");
const nodes = computed(() =>
  props.text
    ? parseMarkdownToStructure(props.text, md, {
        final: !props.streaming,
        reuseStableTopLevelNodes: true,
        customHtmlTags: Object.keys(customMarkdownTags),
      })
    : [],
);
const highlighter = useService(MarkdownHighlighterService);
if (typeof requestIdleCallback === "function") {
  requestIdleCallback(() => void highlighter.load());
} else {
  setTimeout(() => void highlighter.load(), 0);
}
const rootEl = ref<HTMLElement>();

function followFragment(event: MouseEvent) {
  if (event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
  const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>("a[href]") : null;
  const href = link?.getAttribute("href");
  if (!href?.startsWith("#") || !rootEl.value) return;
  let fragment: string;
  try {
    fragment = decodeURIComponent(href.slice(1));
  } catch {
    return;
  }
  const seen = new Map<string, number>();
  const target = Array.from(rootEl.value.querySelectorAll<HTMLElement>("[id], h1, h2, h3, h4, h5, h6")).find(element => {
    if (element.id === fragment) return true;
    if (!/^H[1-6]$/.test(element.tagName)) return false;
    const slug = (element.textContent ?? "").trim().toLowerCase().replace(/\s+/g, "-").replace(/[^\p{L}\p{N}_-]/gu, "");
    const ordinal = seen.get(slug) ?? 0;
    seen.set(slug, ordinal + 1);
    return (ordinal ? `${slug}-${ordinal}` : slug) === fragment;
  });
  if (!target) return;
  event.preventDefault();
  target.tabIndex = -1;
  target.scrollIntoView({ block: "start" });
  target.focus({ preventScroll: true });
}
</script>

<template>
  <div ref="rootEl" class="markdown" @copy="handleSanitizedCopy($event, rootEl)" @click="followFragment">
    <div class="markstream-vue markdown-renderer" :class="{ dark: isDark }">
      <MarkdownRender
        v-for="(node, index) in nodes"
        :key="index"
        v-memo="[node, isDark, index === nodes.length - 1 && streaming]"
        custom-id="harness-markdown"
        :custom-html-tags="['visual']"
        :nodes="[node]"
        :final="!streaming || index < nodes.length - 1"
        :is-dark="isDark"
        :smooth-streaming="false"
        :typewriter="false"
        :fade="false"
        :show-tooltips="false"
        :node-virtual="false"
        :render-as-fragment="true"
      />
    </div>
  </div>
</template>

<style scoped>
.markdown :deep(thead th) {
  position: relative;
  white-space: nowrap;
  text-align: start;
}
.markdown :deep(.table-node .text-center) {
  text-align: center;
}
.markdown :deep(.table-node .text-right) {
  text-align: right;
}
.markdown :deep(.table-node__resize-handle) {
  position: absolute;
  top: 0;
  right: -4px;
  bottom: 0;
  z-index: 1;
  width: 8px;
  padding: 0;
  border: 0;
  background: transparent;
  cursor: col-resize;
  touch-action: none;
}
@container (max-width: 480px) {
  .markdown :deep(thead th) {
    padding-left: 0;
  }
}
</style>
