<!-- UI reference skill: vscode-ui; revision: 4378eb0b965339a354d357fcb5ae33d2e10bf20e; components: StatusBar, StatusBarEntry, StatusBarTooltip. Adaptation: Native buttons for commands, UnoCSS codicons, and Reka tooltips. -->
<script setup lang="ts">
import type { StatusBarItem } from "@harness/ui-status-bar";
import { MarkdownRender } from "markstream-vue";
import { TooltipContent, TooltipPortal, TooltipRoot, TooltipTrigger } from "reka-ui";
import { computed, nextTick, onBeforeUnmount, ref, watch, watchEffect } from "vue";

const props = defineProps<{ item: StatusBarItem; dark: boolean }>();
const emit = defineEmits<{ activate: [command: string] }>();
const element = ref<HTMLElement>();
const tooltipMarkdownEl = ref<HTMLElement>();
const tooltipOpen = ref(false);
const themeIconPattern = /(?<!\\)\$\(([a-z0-9-]+)(~spin)?\)/gi;

function replaceThemeIcons(root: HTMLElement) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const targets: Text[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const textNode = node as Text;
    if (textNode.parentElement?.closest("code, pre")) continue;
    const value = textNode.nodeValue;
    if (value && (value.includes("$(") || value.includes("\\$("))) {
      targets.push(textNode);
    }
  }
  for (const textNode of targets) {
    const text = textNode.nodeValue ?? "";
    const fragment = document.createDocumentFragment();
    let start = 0;
    let matched = false;
    for (const match of text.matchAll(themeIconPattern)) {
      matched = true;
      if (match.index > start) {
        fragment.append(text.slice(start, match.index).replaceAll("\\$(", "$("));
      }
      const icon = document.createElement("span");
      const name = match[1]!.toLowerCase();
      icon.className = match[2]
        ? `status-icon i-codicon-${name} status-icon-spin`
        : `status-icon i-codicon-${name}`;
      icon.setAttribute("aria-hidden", "true");
      fragment.append(icon);
      start = match.index + match[0].length;
    }
    if (!matched && text.includes("\\$(")) {
      textNode.nodeValue = text.replaceAll("\\$(", "$(");
      continue;
    }
    if (!matched) continue;
    if (start < text.length) {
      fragment.append(text.slice(start).replaceAll("\\$(", "$("));
    }
    textNode.replaceWith(fragment);
  }
}

watchEffect((onCleanup) => {
  const el = tooltipMarkdownEl.value;
  const tooltip = props.item.tooltip;
  if (!el || !tooltip || typeof tooltip === "string" || tooltip.supportThemeIcons === false) return;
  void tooltip.markdown;
  let scheduled = false;
  const run = () => {
    scheduled = false;
    replaceThemeIcons(el);
  };
  void nextTick(run);
  const observer = new MutationObserver(() => {
    if (scheduled) return;
    scheduled = true;
    queueMicrotask(run);
  });
  observer.observe(el, { childList: true, subtree: true, characterData: true });
  onCleanup(() => observer.disconnect());
});

function activate() {
  if (props.item.command) emit("activate", props.item.command);
  else if (props.item.tooltip) tooltipOpen.value = true;
}

function preserveFocus() {
  if (!element.value?.contains(document.activeElement)) return;
  const bar = element.value.closest<HTMLElement>("footer.statusbar");
  void nextTick(() => {
    if (bar?.isConnected && document.activeElement === document.body) bar.focus({ preventScroll: true });
  });
}
watch(() => [props.item.text, props.item.command], preserveFocus);
onBeforeUnmount(preserveFocus);

const label = computed(() => {
  const text = props.item.text;
  const parts: ({ text: string } | { icon: string; spin: boolean })[] = [];
  let start = 0;
  for (const match of text.matchAll(/(?<!\\)\$\(([a-z0-9-]+)(~spin)?\)/gi)) {
    if (match.index > start) {
      parts.push({ text: text.slice(start, match.index).replaceAll("\\$(", "$(") });
    }
    parts.push({ icon: match[1]!, spin: !!match[2] });
    start = match.index + match[0].length;
  }
  if (start < text.length) parts.push({ text: text.slice(start).replaceAll("\\$(", "$(") });
  return parts;
});

const appearance = computed(() => {
  const { background, color } = props.item;
  if (background) {
    const backgroundColor = `var(--vscode-statusBarItem-${background}Background, var(--${background}-bg))`;
    return {
      "--status-item-background": backgroundColor,
      "--status-item-hover": `var(--vscode-statusBarItem-${background}HoverBackground, color-mix(in srgb, ${backgroundColor}, var(--fg) 15%))`,
      "--status-item-pressed": `color-mix(in srgb, ${backgroundColor}, var(--fg) 26%)`,
      "--status-item-foreground": `var(--vscode-statusBarItem-${background}Foreground, var(--${background}-fg))`,
      "--status-item-hover-foreground": `var(--vscode-statusBarItem-${background}HoverForeground, var(--vscode-statusBarItem-${background}Foreground, var(--${background}-fg)))`,
    };
  }
  return { "--status-item-foreground": color };
});

const ariaLabel = computed(() => {
  const text = label.value
    .flatMap((part) => ("text" in part ? part.text : []))
    .join("")
    .trim();
  const description = label.value.map((part) =>
    "text" in part ? part.text : ` ${part.icon.replaceAll("-", " ")} `,
  ).join("").replace(/\s+/g, " ").trim();
  return props.item.accessibilityInformation?.label ?? (text ? description : props.item.name || description);
});
</script>

<template>
  <TooltipRoot v-if="item.text" v-model:open="tooltipOpen" :disabled="!item.tooltip" :disable-closing-trigger="!item.command">
    <TooltipTrigger as-child>
      <component
        :is="item.command ? 'button' : 'span'"
        ref="element"
        :type="item.command ? 'button' : undefined"
        class="statusbar-item"
        :data-status-id="item.id"
        :class="{ 'statusbar-passive': !item.command }"
        :tabindex="!item.command && item.tooltip ? 0 : undefined"
        :aria-label="ariaLabel"
        :role="item.accessibilityInformation?.role"
        :style="appearance"
        @click="activate"
      >
        <template v-for="(part, index) in label" :key="index">
          <span
            v-if="'icon' in part"
            class="status-icon"
            :class="[`i-codicon-${part.icon.toLowerCase()}`, { 'status-icon-spin': part.spin }]"
            aria-hidden="true"
          />
          <span v-else class="statusbar-text">{{ part.text }}</span>
        </template>
      </component>
    </TooltipTrigger>
    <TooltipPortal v-if="item.tooltip">
      <TooltipContent class="workbench-status-tooltip" side="top" :side-offset="6" :collision-padding="8">
        <span v-if="typeof item.tooltip === 'string'">{{ item.tooltip }}</span>
        <div v-else ref="tooltipMarkdownEl" class="workbench-status-tooltip-markdown">
          <MarkdownRender
            :content="item.tooltip.markdown"
            :is-dark="dark"
            :final="true"
            :node-virtual="false"
            :show-tooltips="false"
            html-policy="escape"
            render-code-blocks-as-pre
          />
        </div>
      </TooltipContent>
    </TooltipPortal>
  </TooltipRoot>
</template>

<style scoped>
.statusbar-item {
  flex: 0 0 auto;
  min-width: 0;
  max-width: min(40vw, 360px);
  overflow: hidden;
  white-space: pre;
}

.statusbar-text {
  overflow: hidden;
  text-overflow: ellipsis;
}

.status-icon {
  flex-shrink: 0;
}

.status-icon-spin,
:global(.workbench-status-tooltip .status-icon-spin) {
  animation: status-icon-spin 1.5s steps(30) infinite;
}

@keyframes status-icon-spin {
  to {
    transform: rotate(360deg);
  }
}

.statusbar-passive {
  cursor: default;
}

@media (prefers-reduced-motion: reduce) {
  .status-icon-spin,
  :global(.workbench-status-tooltip .status-icon-spin) {
    animation: none;
  }
}

:global(.workbench-status-tooltip) {
  z-index: 2600;
  max-width: min(500px, calc(100vw - 24px));
  max-height: min(420px, var(--reka-tooltip-content-available-height, calc(100dvh - 32px)));
  overflow: auto;
  padding: 4px 8px;
  background: var(--raised);
  color: var(--fg);
  border: 1px solid var(--border);
  border-radius: 4px;
  box-shadow: 0 4px 12px var(--shadow);
  font-size: 12px;
  line-height: 1.5;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
:global(.workbench-status-tooltip-markdown) {
  white-space: normal;
  font-size: 12px;
  line-height: 1.5;
  --ms-text-body: 12px;
  --ms-leading-body: 1.5;
  --ms-text-h1: 14px;
  --ms-text-h2: 13px;
  --ms-text-h3: 12px;
  --ms-text-h4: 12px;
  --ms-text-h5: 12px;
  --ms-text-h6: 12px;
  --ms-leading-h1: 1.25;
  --ms-leading-h2: 1.25;
  --ms-leading-h3: 1.25;
  --ms-flow-paragraph-y: 6px;
  --ms-flow-list-y: 4px;
  --ms-flow-list-item-y: 2px;
  --ms-flow-list-indent: 18px;
  --ms-flow-blockquote-y: 6px;
  --ms-flow-blockquote-indent: 10px;
  --ms-flow-hr-y: 6px;
  --ms-flow-codeblock-y: 6px;
  --ms-flow-table-y: 6px;
  --ms-flow-heading-1-mt: 0;
  --ms-flow-heading-1-mb: 4px;
  --ms-flow-heading-2-mt: 6px;
  --ms-flow-heading-2-mb: 4px;
  --ms-flow-heading-3-mt: 6px;
  --ms-flow-heading-3-mb: 4px;
  --ms-flow-heading-4-mt: 4px;
  --ms-flow-heading-4-mb: 2px;
  --ms-flow-heading-5-mt: 4px;
  --ms-flow-heading-5-mb: 2px;
  --ms-flow-heading-6-mt: 4px;
  --ms-flow-heading-6-mb: 2px;
}
:global(.workbench-status-tooltip-markdown .markstream-vue) {
  font: inherit;
  color: inherit;
}
:global(.workbench-status-tooltip-markdown p) {
  margin: 6px 0;
  font-size: inherit;
  line-height: inherit;
}
:global(.workbench-status-tooltip-markdown :is(p, ul, ol, pre, blockquote, h1, h2, h3, h4, h5, h6):first-child) {
  margin-top: 0;
}
:global(.workbench-status-tooltip-markdown :is(p, ul, ol, pre, blockquote):last-child) {
  margin-bottom: 0;
}
:global(.workbench-status-tooltip-markdown hr) {
  border: 0;
  border-top: 1px solid var(--border);
  margin: 6px -8px;
  height: 1px;
}
:global(.workbench-status-tooltip-markdown ul),
:global(.workbench-status-tooltip-markdown ol) {
  margin: 4px 0;
  padding-left: 18px;
}
:global(.workbench-status-tooltip-markdown li) {
  margin: 2px 0;
}
:global(.workbench-status-tooltip-markdown li > p) {
  margin: 0;
}
:global(.workbench-status-tooltip-markdown a) {
  color: var(--accent);
  text-decoration: none;
}
:global(.workbench-status-tooltip-markdown a:hover) {
  text-decoration: underline;
}
:global(.workbench-status-tooltip-markdown strong) {
  color: var(--strong);
  font-weight: 550;
}
:global(.workbench-status-tooltip-markdown :not(pre) > code) {
  font-size: 11px;
  background: var(--code);
  padding: 1px 4px;
  border-radius: 3px;
}
:global(.workbench-status-tooltip-markdown pre) {
  margin: 6px 0;
  padding: 6px 8px;
  border-radius: 4px;
  border: 1px solid var(--border);
  background: var(--code);
  font-size: 11px;
  line-height: 1.45;
  overflow-x: auto;
}
:global(.workbench-status-tooltip .status-icon) {
  font-size: 13px;
  vertical-align: -2px;
}
</style>
