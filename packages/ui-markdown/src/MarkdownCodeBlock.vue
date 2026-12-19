<script setup lang="ts">
import { computed, onScopeDispose, ref, shallowRef, watch } from "vue";
import { ContextMenu, IconButton } from "@harness/ui-components-base";
import { useService } from "@harness/ui-di";
import { UiNotificationService } from "@harness/ui-notifications";
import { UiThemeService } from "@harness/ui-theme";
import { type HighlightSpan, MarkdownHighlighterService, StreamingHighlightSession } from "./markdown.ts";

const props = withDefaults(
  defineProps<{
    code: string;
    lang?: string;
    complete?: boolean;
    framed?: boolean;
  }>(),
  { lang: "", complete: true, framed: true },
);

const theme = useService(UiThemeService);
const notifications = useService(UiNotificationService);
const highlighter = useService(MarkdownHighlighterService);

void highlighter.load();
const session = new StreamingHighlightSession(highlighter);
const copied = ref(false);
const block = ref<HTMLElement>();
const selectionText = ref("");
const menuRequested = ref(false);
const menuGroups = computed(() =>
  menuRequested.value
    ? highlighter.codeMenu.resolve({
        code: props.code,
        language: props.lang,
        selection: selectionText.value,
        selectAll: () => {
          const code = block.value?.querySelector("pre code");
          if (!code) return;
          const range = document.createRange();
          range.selectNodeContents(code);
          const selection = window.getSelection();
          selection?.removeAllRanges();
          selection?.addRange(range);
        },
      })
    : [],
);
function captureSelection() {
  menuRequested.value = true;
  const selection = window.getSelection();
  const code = block.value?.querySelector("pre code");
  const range = selection?.rangeCount === 1 ? selection.getRangeAt(0) : undefined;
  selectionText.value = range && code?.contains(range.commonAncestorContainer)
    ? selection?.toString() ?? "" : "";
}

function syncHorizontalScroll(event: Event) {
  const element = event.currentTarget as HTMLElement;
  element.style.setProperty("--md-code-scroll-left", `${element.scrollLeft}px`);
}
let copiedTimer: ReturnType<typeof setTimeout> | undefined;
let highlightRaf: number | undefined;
onScopeDispose(() => {
  clearTimeout(copiedTimer);
  if (highlightRaf !== undefined && typeof cancelAnimationFrame === "function") {
    cancelAnimationFrame(highlightRaf);
  }
});

const isVisible = ref(typeof IntersectionObserver === "undefined" || !props.complete);
watch(
  block,
  (el, _prev, onCleanup) => {
    if (!el || isVisible.value || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          isVisible.value = true;
          observer.disconnect();
        }
      },
      { rootMargin: "400px 0px" },
    );
    observer.observe(el);
    onCleanup(() => observer.disconnect());
  },
  { flush: "post" },
);

const lines = shallowRef<readonly HighlightSpan[][] | undefined>(
  isVisible.value ? session.update(props.code, props.lang, theme.theme.value) : undefined,
);

function flushHighlight() {
  if (highlightRaf !== undefined && typeof cancelAnimationFrame === "function") {
    cancelAnimationFrame(highlightRaf);
    highlightRaf = undefined;
  }
  if (!isVisible.value) return;
  lines.value = session.update(props.code, props.lang, theme.theme.value);
}

watch(
  [
    () => props.code,
    () => props.lang,
    () => theme.theme.value,
    () => props.complete,
    () => highlighter.ready.value,
    () => highlighter.grammarVersion.value,
    isVisible,
  ],
  ([, , , complete, , , visible], [, prevLang, prevTheme, , prevReady, prevGrammar, prevVisible]) => {
    if (!visible) return;
    if (
      complete ||
      visible !== prevVisible ||
      props.lang !== prevLang ||
      theme.theme.value !== prevTheme ||
      highlighter.ready.value !== prevReady ||
      highlighter.grammarVersion.value !== prevGrammar ||
      typeof requestAnimationFrame !== "function"
    ) {
      flushHighlight();
      return;
    }
    if (highlightRaf === undefined) {
      highlightRaf = requestAnimationFrame(() => {
        highlightRaf = undefined;
        lines.value = session.update(props.code, props.lang, theme.theme.value);
      });
    }
  },
  { flush: "sync" },
);

const plainLines = computed(() => props.code.split("\n"));

watch([() => props.code, () => props.lang], () => {
  copied.value = false;
  clearTimeout(copiedTimer);
});

async function copyCode() {
  const code = props.code;
  try {
    await navigator.clipboard.writeText(code);
    if (props.code !== code) return;
    copied.value = true;
    clearTimeout(copiedTimer);
    copiedTimer = setTimeout(() => {
      copied.value = false;
    }, 1500);
  } catch {
    notifications.error("Clipboard is not available in this browser");
  }
}
</script>

<template>
  <ContextMenu label="Code actions" :groups="menuGroups"
    :on-error="() => notifications.error('Clipboard is not available in this browser')">
    <div
      ref="block"
      class="md-code-block"
      :class="{
        unframed: !framed,
        wrap: framed && highlighter.codeBlockWordWrap.value,
        'line-numbers': framed && highlighter.codeBlockLineNumbers.value,
      }"
      @contextmenu.capture="captureSelection" @keydown.capture="captureSelection">
      <div v-if="framed" class="md-code-head">
        <span class="md-code-lang" :title="lang || 'text'">{{ lang || "text" }}</span>
        <span class="spacer" />
        <IconButton
          :icon="copied ? 'i-codicon-check' : 'i-codicon-copy'"
          :label="copied ? 'Code copied' : 'Copy code'"
          @click="copyCode"
        />
        <span class="sr-only" role="status">{{ copied ? "Code copied" : "" }}</span>
      </div>
      <pre
        class="shiki md-code-pre"
        @scroll.passive="syncHorizontalScroll"
      ><code><template v-if="lines"><span v-for="(line, lineIndex) in lines" :key="lineIndex" v-memo="[line, lineIndex === lines.length - 1]" class="line"><span v-for="(span, spanIndex) in line" :key="spanIndex" :style="{ color: span.color, fontStyle: span.fontStyle && span.fontStyle & 1 ? 'italic' : undefined, fontWeight: span.fontStyle && span.fontStyle & 2 ? 'bold' : undefined }">{{ span.text }}</span>{{ lineIndex < lines.length - 1 ? "\n" : "" }}</span></template><template v-else><span v-for="(line, lineIndex) in plainLines" :key="lineIndex" v-memo="[line, lineIndex === plainLines.length - 1]" class="line">{{ line }}{{ lineIndex < plainLines.length - 1 ? "\n" : "" }}</span></template></code></pre>
    </div>
  </ContextMenu>
</template>
