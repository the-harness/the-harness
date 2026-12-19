<!-- UI reference skill: vscode-ui; revision: 4378eb0b965339a354d357fcb5ae33d2e10bf20e; components: Theme. Adaptation: webview iframe defaults inherit workbench colors and typography. -->
<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, toRaw, watch } from "vue";
import { useService } from "@harness/ui-di";
import { TabContext } from "@harness/ui-tabs";
import { UiWebviewService } from "./index.ts";
import { WebviewTabDescriptor } from "./WebviewTab.ts";

const props = defineProps<{ webviewId?: string }>();

let tabContext: TabContext<WebviewTabDescriptor> | undefined;
if (!props.webviewId) {
  try {
    tabContext = useService(TabContext) as TabContext<WebviewTabDescriptor>;
  } catch {
    tabContext = undefined;
  }
}
const resolvedWebviewId = computed(() => props.webviewId ?? tabContext?.descriptor.webviewId ?? "");
const webview = useService(UiWebviewService);
const iframeRef = ref<HTMLIFrameElement | null>(null);
const ready = ref(false);
const channel = crypto.randomUUID();

const panel = computed(() =>
  resolvedWebviewId.value ? webview.panels.get(resolvedWebviewId.value) : undefined,
);
function readTheme() {
  const root = getComputedStyle(document.documentElement);
  const body = getComputedStyle(document.body);
  const token = (name: string, fallback: string) => root.getPropertyValue(name).trim() || fallback;
  const isLight =
    document.documentElement.dataset.theme === "light" || root.colorScheme === "light";

  const bg = token("--bg", body.backgroundColor);
  const surface = token("--surface", bg);
  const raised = token("--raised", surface);
  const input = token("--input", bg);
  const border = token("--border", isLight ? "#e5e5e5" : "#2a2b2c");
  const controlBorder = token("--control-border", border);
  const fg = token("--fg", body.color);
  const strong = token("--strong", fg);
  const muted = token("--muted", fg);
  const subtle = token("--subtle", muted);
  const accent = token("--accent", isLight ? "#0069cc" : "#48a0c7");
  const button = token("--button", accent);
  const buttonHover = token("--button-hover", button);
  const hover = token("--hover", isLight ? "#00000014" : "#ffffff14");
  const selected = token("--selected", hover);
  const selectionBorder = token("--selection-border", accent);
  const menuSelection = token("--menu-selection", isLight ? "#0069cc1a" : "#3994bc26");
  const quickInputFocusBg = token("--quick-input-focus-bg", button);
  const quickInputFocusFg = token("--quick-input-focus-fg", "#ffffff");
  const red = token("--red", isLight ? "#ad0707" : "#f48771");
  const warningFg = token("--warning-fg", isLight ? "#8c6500" : "#cca700");
  const code = token("--code", isLight ? "#eaeaea" : "#16191d");
  const scrollbarThumb = token("--scrollbar-thumb", isLight ? "#00000033" : "#8884");
  const scrollbarThumbHover = token("--scrollbar-thumb-hover", isLight ? "#00000055" : "#8887");
  const scrollbarThumbActive = token("--scrollbar-thumb-active", isLight ? "#00000080" : "#888b");
  const secondaryBtnBg = isLight ? "#e5e5e5" : "#3a3d41";
  const secondaryBtnHoverBg = isLight ? "#d8d8d8" : "#45494e";
  const monoFont = token("--font-mono", "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace");

  const defaults: Record<string, string> = {
    // Foreground / links / code
    "--vscode-foreground": fg,
    "--vscode-descriptionForeground": muted,
    "--vscode-disabledForeground": subtle,
    "--vscode-errorForeground": red,
    "--vscode-icon-foreground": fg,
    "--vscode-textLink-foreground": accent,
    "--vscode-textLink-activeForeground": buttonHover,
    "--vscode-textPreformat-foreground": strong,
    "--vscode-textPreformat-background": code,
    "--vscode-textBlockQuote-background": surface,
    "--vscode-textBlockQuote-border": accent,
    "--vscode-textCodeBlock-background": code,
    "--vscode-textSeparator-foreground": border,
    // Surfaces / borders / focus
    "--vscode-editor-background": bg,
    "--vscode-editor-foreground": fg,
    "--vscode-sideBar-background": surface,
    "--vscode-sideBar-foreground": fg,
    "--vscode-sideBar-border": border,
    "--vscode-sideBarSectionHeader-background": surface,
    "--vscode-sideBarSectionHeader-foreground": strong,
    "--vscode-panel-background": surface,
    "--vscode-panel-border": border,
    "--vscode-editorWidget-background": raised,
    "--vscode-editorWidget-foreground": fg,
    "--vscode-editorWidget-border": controlBorder,
    "--vscode-widget-border": controlBorder,
    "--vscode-focusBorder": selectionBorder,
    // Buttons
    "--vscode-button-background": button,
    "--vscode-button-foreground": "#ffffff",
    "--vscode-button-hoverBackground": buttonHover,
    "--vscode-button-border": "transparent",
    "--vscode-button-secondaryBackground": secondaryBtnBg,
    "--vscode-button-secondaryForeground": fg,
    "--vscode-button-secondaryHoverBackground": secondaryBtnHoverBg,
    "--vscode-button-separator": isLight ? "rgba(255, 255, 255, 0.4)" : "rgba(255, 255, 255, 0.25)",
    // Inputs / dropdowns / checkboxes
    "--vscode-input-background": input,
    "--vscode-input-foreground": fg,
    "--vscode-input-border": controlBorder,
    "--vscode-input-placeholderForeground": muted,
    "--vscode-inputOption-activeBackground": menuSelection,
    "--vscode-inputOption-activeBorder": selectionBorder,
    "--vscode-inputOption-activeForeground": strong,
    "--vscode-dropdown-background": input,
    "--vscode-dropdown-foreground": fg,
    "--vscode-dropdown-border": controlBorder,
    "--vscode-dropdown-listBackground": raised,
    "--vscode-checkbox-background": input,
    "--vscode-checkbox-foreground": fg,
    "--vscode-checkbox-border": controlBorder,
    // Lists / badges / toolbar / scrollbars / notifications
    "--vscode-list-hoverBackground": hover,
    "--vscode-list-activeSelectionBackground": quickInputFocusBg,
    "--vscode-list-activeSelectionForeground": quickInputFocusFg,
    "--vscode-list-inactiveSelectionBackground": selected,
    "--vscode-badge-background": button,
    "--vscode-badge-foreground": "#ffffff",
    "--vscode-toolbar-hoverBackground": hover,
    "--vscode-scrollbarSlider-background": scrollbarThumb,
    "--vscode-scrollbarSlider-hoverBackground": scrollbarThumbHover,
    "--vscode-scrollbarSlider-activeBackground": scrollbarThumbActive,
    "--vscode-progressBar-background": accent,
    "--vscode-notifications-background": raised,
    "--vscode-notifications-foreground": fg,
    "--vscode-notifications-border": controlBorder,
    "--vscode-notificationsInfoIcon-foreground": accent,
    "--vscode-notificationsWarningIcon-foreground": warningFg,
    "--vscode-notificationsErrorIcon-foreground": red,
    // Typography
    "--vscode-font-family": body.fontFamily,
    "--vscode-font-size": body.fontSize,
    "--vscode-font-weight": body.fontWeight,
    "--vscode-editor-font-family": monoFont,
    "--vscode-editor-font-size": body.fontSize,
    "--vscode-editor-font-weight": body.fontWeight,
  };

  const defaultVars = Object.entries(defaults)
    .map(([name, value]) => `${name}:${value};`)
    .join("");
  const explicitVars = Array.from(root)
    .filter((name) => name.startsWith("--vscode-"))
    .map((name) => `${name}:${root.getPropertyValue(name)};`)
    .join("");

  return {
    kind: isLight ? "vscode-light" : "vscode-dark",
    css: `:root{color-scheme:${root.colorScheme};${defaultVars}${explicitVars}}body{color:var(--vscode-foreground);background:var(--vscode-editor-background);font-family:var(--vscode-font-family);font-size:var(--vscode-font-size);font-weight:var(--vscode-font-weight);}`,
  };
}
let theme = readTheme();
const staticThemeRevision = ref(0);
const themeObserver = new MutationObserver(() => {
  const next = readTheme();
  if (next.css === theme.css && next.kind === theme.kind) return;
  theme = next;
  if (panel.value?.enableScripts)
    iframeRef.value?.contentWindow?.postMessage({ channel, type: "theme", theme }, "*");
  else staticThemeRevision.value++;
});
const html = computed(() => {
  const state = panel.value;
  if (!state?.enableScripts) void staticThemeRevision.value;
  const document = new DOMParser().parseFromString(state?.html ?? "", "text/html");
  const nonce = crypto.randomUUID();
  for (const meta of document.querySelectorAll('meta[http-equiv="Content-Security-Policy" i]')) {
    const directives = (meta.getAttribute("content") ?? "")
      .split(";")
      .map((value) => value.trim())
      .filter(Boolean);
    const styleIndex = directives.findIndex((value) => /^style-src(?:\s|$)/.test(value));
    const defaultStyle = directives.find((value) => /^default-src(?:\s|$)/.test(value));
    if (styleIndex < 0 && defaultStyle && !defaultStyle.includes("'unsafe-inline'"))
      directives.push(`${defaultStyle.replace(/^default-src/, "style-src")} 'nonce-${nonce}'`);
    else if (styleIndex >= 0 && !directives[styleIndex]!.includes("'unsafe-inline'"))
      directives[styleIndex] += ` 'nonce-${nonce}'`;
    const scriptIndex = directives.findIndex((value) => /^script-src(?:\s|$)/.test(value));
    if (scriptIndex < 0) directives.push(`script-src 'nonce-${nonce}'`);
    else directives[scriptIndex] += ` 'nonce-${nonce}'`;
    const elementScriptIndex = directives.findIndex((value) => /^script-src-elem(?:\s|$)/.test(value));
    if (elementScriptIndex >= 0) directives[elementScriptIndex] += ` 'nonce-${nonce}'`;
    meta.setAttribute("content", directives.join("; "));
  }
  const style = document.createElement("style");
  style.id = "harness-webview-theme";
  style.setAttribute("nonce", nonce);
  style.textContent = theme.css;
  document.head.prepend(style);
  document.body.classList.add(theme.kind);
  document.body.dataset.vscodeThemeKind = theme.kind;
  if (!state?.enableScripts) return "<!DOCTYPE html>" + document.documentElement.outerHTML;
  const script = document.createElement("script");
  script.setAttribute("nonce", nonce);
  script.textContent = `(() => {
    const send = parent.postMessage.bind(parent);
    const channel = ${JSON.stringify(channel)};
    window.addEventListener('message', event => {
      if (event.source !== parent || event.data?.channel !== channel || event.data.type !== 'theme') return;
      event.stopImmediatePropagation();
      document.getElementById('harness-webview-theme').textContent = event.data.theme.css;
      document.body.classList.remove('vscode-dark', 'vscode-light');
      document.body.classList.add(event.data.theme.kind);
      document.body.dataset.vscodeThemeKind = event.data.theme.kind;
    });
    let acquired = false;
    let state = ${JSON.stringify(toRaw(state).state ?? null).replace(/</g, "\\u003c")};
    window.acquireVsCodeApi = () => {
      if (acquired) throw new Error('VS Code API has already been acquired');
      acquired = true;
      return Object.freeze({
        postMessage: message => send({ channel, type: 'message', message }, '*'),
        getState: () => state,
        setState: value => { state = value; send({ channel, type: 'state', state }, '*'); return value; }
      });
    };
    document.addEventListener('click', event => {
      const link = event.target instanceof Element ? event.target.closest('a[href]') : null;
      const href = link?.getAttribute('href');
      if (event.defaultPrevented || !href?.startsWith('#')) return;
      event.preventDefault();
      if (href === '#') window.scrollTo(0, 0);
      else {
        let id = href.slice(1);
        try { id = decodeURIComponent(id); } catch {}
        (document.getElementById(id) ?? document.getElementsByName(id)[0])?.scrollIntoView();
      }
    });
    window.addEventListener('DOMContentLoaded', () => send({ channel, type: 'ready' }, '*'), { once: true });
  })();`;
  // The host bootstrap must run before any extension script; CSP metadata still precedes it.
  const firstExtensionScript = document.querySelector("script");
  if (firstExtensionScript) firstExtensionScript.before(script);
  else document.head.append(script);
  return "<!DOCTYPE html>" + document.documentElement.outerHTML;
});
watch(
  [iframeRef, html],
  ([frame, content]) => {
    if (!frame || frame.srcdoc === content) return;
    ready.value = false;
    // Navigate only after the mounted frame has its sandbox permissions.
    frame.srcdoc = content;
  },
  { flush: "post" },
);

function flushMessages() {
  if (!ready.value || !iframeRef.value?.contentWindow) return;
  const list = panel.value?.outbox;
  while (list?.length) iframeRef.value.contentWindow.postMessage(toRaw(list.shift()), "*");
}

watch(() => panel.value?.outbox.length ?? 0, flushMessages);

function onWindowMessage(event: MessageEvent) {
  if (event.source !== iframeRef.value?.contentWindow) return;
  if (event.data?.channel !== channel) return;
  if (event.data.type === "ready") {
    iframeRef.value?.contentWindow?.postMessage({ channel, type: "theme", theme }, "*");
    ready.value = true;
    flushMessages();
  } else if (event.data.type === "state") {
    if (panel.value) panel.value.state = event.data.state;
  } else if (event.data.type === "message" && resolvedWebviewId.value)
    webview.emitMessage(resolvedWebviewId.value, event.data.message);
}

onMounted(() => {
  window.addEventListener("message", onWindowMessage);
  themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "style", "class"] });
});

onBeforeUnmount(() => {
  window.removeEventListener("message", onWindowMessage);
  themeObserver.disconnect();
});
</script>

<template>
  <div class="webview-panel-view">
    <iframe
      :key="panel?.enableScripts ? 'scripts' : 'no-scripts'"
      ref="iframeRef"
      class="webview-iframe"
      :title="panel?.title || 'Webview'"
      :sandbox="panel?.enableScripts ? 'allow-scripts' : ''"
    />
  </div>
</template>

<style scoped>
.webview-panel-view {
  min-width: 0;
  min-height: 0;
  width: 100%;
  height: 100%;
  display: flex;
}

.webview-iframe {
  min-width: 0;
  min-height: 0;
  width: 100%;
  height: 100%;
  border: none;
  background: transparent;
}
</style>
