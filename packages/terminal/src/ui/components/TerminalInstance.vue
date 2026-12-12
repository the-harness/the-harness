<!-- UI reference skill: vscode-ui; revision: 4378eb0b965339a354d357fcb5ae33d2e10bf20e; components: FindInput, ActionBar. Adaptation: Responsive terminal search with labeled input and compact icon actions. -->
<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref, useId, watch } from "vue";
import { Terminal, type ITheme } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { Unicode11Addon } from "@xterm/addon-unicode11";
import { ClipboardAddon } from "@xterm/addon-clipboard";
import { SearchAddon } from "@xterm/addon-search";
import { WebglAddon } from "@xterm/addon-webgl";
import "@xterm/xterm/css/xterm.css";
import { useService } from "@harness/ui-di";
import { UiTerminalService } from "../index.ts";
import { registerTerminalLinks, type TerminalLinkSource } from "../links.ts";

const props = defineProps<{
  terminalId: string;
  active: boolean;
  provideLinks?: TerminalLinkSource;
}>();

const emit = defineEmits<{
  exited: [exitCode: number];
  unavailable: [];
  contextmenu: [event: MouseEvent | KeyboardEvent];
}>();

const terminal = useService(UiTerminalService);
const connection = new AbortController();

const containerRef = ref<HTMLElement>();
const searchVisible = ref(false);
const searchQuery = ref("");
const searchFound = ref<boolean>();
const searchInputRef = ref<HTMLInputElement>();
const searchStatusId = useId();
const connectionState = ref<"connecting" | "connected" | "reconnecting">("connecting");

let term: Terminal | undefined;
let fitAddon: FitAddon | undefined;
let extensionLinks: ReturnType<typeof registerTerminalLinks> | undefined;
let searchAddon: SearchAddon | undefined;
let webglAddon: WebglAddon | undefined;
let attached = false;
let resizeObserver: ResizeObserver | undefined;
let themeObserver: MutationObserver | undefined;
let reconnectTimer: number | undefined;
let fitRaf: number | undefined;
let disposed = false;

function readFontFamily(): string {
  const styles = getComputedStyle(document.documentElement);
  return (
    styles.getPropertyValue("--font-mono").trim() ||
    'Menlo, Monaco, "Courier New", ui-monospace, SFMono-Regular, monospace'
  );
}

function readTheme(): ITheme {
  const styles = getComputedStyle(document.documentElement);
  const get = (name: string, fallback: string) => styles.getPropertyValue(name).trim() || fallback;
  const bg = get("--vscode-terminal-background", get("--bg", "#1e1e1e"));
  const fg = get("--vscode-terminal-foreground", get("--fg", "#cccccc"));
  return {
    background: bg,
    foreground: fg,
    cursor: get("--vscode-terminalCursor-foreground", fg),
    cursorAccent: get("--vscode-terminalCursor-background", bg),
    selectionBackground: get("--vscode-terminal-selectionBackground", get("--active-selection", "#264f78")),
    selectionForeground: styles.getPropertyValue("--vscode-terminal-selectionForeground").trim() || undefined,
    selectionInactiveBackground: styles.getPropertyValue("--vscode-terminal-inactiveSelectionBackground").trim() || undefined,
    black: get("--vscode-terminal-ansiBlack", "#1e1e1e"),
    red: get("--vscode-terminal-ansiRed", "#f44747"),
    green: get("--vscode-terminal-ansiGreen", "#6a9955"),
    yellow: get("--vscode-terminal-ansiYellow", "#d7ba7d"),
    blue: get("--vscode-terminal-ansiBlue", "#569cd6"),
    magenta: get("--vscode-terminal-ansiMagenta", "#c586c0"),
    cyan: get("--vscode-terminal-ansiCyan", "#4ec9b0"),
    white: get("--vscode-terminal-ansiWhite", "#d4d4d4"),
    brightBlack: get("--vscode-terminal-ansiBrightBlack", "#808080"),
    brightRed: get("--vscode-terminal-ansiBrightRed", "#f44747"),
    brightGreen: get("--vscode-terminal-ansiBrightGreen", "#6a9955"),
    brightYellow: get("--vscode-terminal-ansiBrightYellow", "#d7ba7d"),
    brightBlue: get("--vscode-terminal-ansiBrightBlue", "#569cd6"),
    brightMagenta: get("--vscode-terminal-ansiBrightMagenta", "#c586c0"),
    brightCyan: get("--vscode-terminal-ansiBrightCyan", "#4ec9b0"),
    brightWhite: get("--vscode-terminal-ansiBrightWhite", "#ffffff"),
  };
}

function writeInput(data: string): void {
  if (attached) void terminal.write(props.terminalId, data).catch((error) => {
    if (!disposed) terminal.error.value = error instanceof Error ? error.message : String(error);
  });
}

function scheduleFit(): void {
  if (!props.active || !fitAddon || !term) return;
  if (fitRaf !== undefined) cancelAnimationFrame(fitRaf);
  fitRaf = requestAnimationFrame(() => {
    fitRaf = undefined;
    if (!props.active || !fitAddon || !term) return;
    const prevCols = term.cols;
    const prevRows = term.rows;
    fitAddon.fit();
    if (attached && (term.cols !== prevCols || term.rows !== prevRows)) {
      void terminal.resize(props.terminalId, term.cols, term.rows).catch(() => {});
    }
  });
}

async function connect(): Promise<void> {
  let reconnect = true;
  try {
    for await (const event of terminal.events(props.terminalId, connection.signal)) {
      if (!term || connection.signal.aborted) return;
      if (event.type === "snapshot") {
        attached = !event.info.exited;
        reconnect = attached;
        connectionState.value = "connected";
        term.reset();
        term.resize(event.info.cols, event.info.rows);
        if (event.data) term.write(event.data);
        term.options.cursorBlink = !event.info.exited;
        term.options.disableStdin = event.info.exited;
        if (event.info.exited) {
          term.writeln("\r\n[Process exited with code " + (event.info.exitCode ?? 0) + "]");
          emit("exited", event.info.exitCode ?? 0);
        }
        scheduleFit();
      } else if (event.type === "data") {
        term.write(event.data);
      } else if (event.type === "resize") {
        if (event.cols !== term.cols || event.rows !== term.rows) {
          term.resize(event.cols, event.rows);
        }
      } else if (event.type === "exit") {
        attached = false;
        reconnect = false;
        connectionState.value = "connected";
        term.options.cursorBlink = false;
        term.options.disableStdin = true;
        term.writeln("\r\n[Process exited with code " + event.exitCode + "]");
        emit("exited", event.exitCode);
      } else if (event.type === "removed" || event.type === "missing") {
        attached = false;
        reconnect = false;
        emit("unavailable");
        return;
      }
    }
  } catch {} finally {
    attached = false;
    if (!connection.signal.aborted && reconnect) {
      connectionState.value = "reconnecting";
      if (term) {
        term.options.cursorBlink = false;
        term.options.disableStdin = true;
      }
      reconnectTimer = window.setTimeout(() => void connect(), 1000);
    }
  }
}

onMounted(() => {
  const el = containerRef.value;
  if (!el) return;

  term = new Terminal({
    cursorBlink: true,
    fontSize: 13,
    lineHeight: 1.35,
    fontFamily: readFontFamily(),
    theme: readTheme(),
    minimumContrastRatio: 4.5,
    scrollback: 5000,
    allowProposedApi: true,
    disableStdin: true,
  });

  fitAddon = new FitAddon();
  searchAddon = new SearchAddon();
  term.loadAddon(fitAddon);
  if (props.provideLinks) {
    extensionLinks = registerTerminalLinks(term, async (line, signal) =>
      props.active ? ((await props.provideLinks?.(props.terminalId, line, signal)) ?? []) : [],
    );
  }
  term.loadAddon(new WebLinksAddon());
  term.loadAddon(new Unicode11Addon());
  term.unicode.activeVersion = "11";
  term.loadAddon(new ClipboardAddon());
  term.loadAddon(searchAddon);

  term.open(el);

  try {
    webglAddon = new WebglAddon();
    webglAddon.onContextLoss(() => {
      webglAddon?.dispose();
      webglAddon = undefined;
    });
    term.loadAddon(webglAddon);
  } catch {
    // Fallback to canvas/dom renderer
  }

  const usesMetaKey = /Mac|iPhone|iPad|iPod/.test(navigator.platform);
  term.attachCustomKeyEventHandler((event) => {
    if (event.type !== "keydown" || event.isComposing || event.keyCode === 229) return true;
    const isMod = (event.metaKey || event.ctrlKey) && !event.altKey;
    const key = event.key.toLowerCase();

    if (isMod && key === "c" && term?.hasSelection()) {
      if (usesMetaKey ? event.metaKey : event.ctrlKey) return false;
      const selection = term.getSelection();
      if (selection) {
        void navigator.clipboard.writeText(selection).catch((error) => {
          if (!disposed) terminal.error.value = error instanceof Error ? error.message : String(error);
        });
      }
      return false;
    }

    if (isMod && key === "v") {
      // Xterm's native paste listener handles the browser shortcut.
      if (!(usesMetaKey ? event.metaKey : event.ctrlKey)) {
        event.preventDefault();
        void navigator.clipboard?.readText?.().then(
          (text) => {
            if (!disposed && text) term?.paste(text);
          },
          () => {},
        );
      }
      return false;
    }

    if (isMod && key === "k") {
      event.preventDefault();
      event.stopPropagation();
      term?.clear();
      return false;
    }

    if (isMod && !event.shiftKey && key === "f") {
      event.preventDefault();
      event.stopPropagation();
      openSearch();
      return false;
    }

    if (event.metaKey && event.key === "Backspace") {
      writeInput("\x15");
      return false;
    }

    return true;
  });

  term.onData(writeInput);
  term.onWriteParsed(() => {
    if (props.active && searchVisible.value && searchQuery.value) refreshSearch(true);
  });

  resizeObserver = new ResizeObserver(() => {
    scheduleFit();
  });
  resizeObserver.observe(el);

  themeObserver = new MutationObserver(() => {
    if (term) {
      term.options.theme = readTheme();
    }
  });
  themeObserver.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["class", "style", "data-theme"],
  });

  void connect();
});

watch(
  () => props.active,
  (active) => {
    if (active) {
      scheduleFit();
      if (searchVisible.value && searchQuery.value) refreshSearch();
    } else {
      extensionLinks?.cancel();
    }
  },
);

function openSearch(): void {
  const origin = document.activeElement;
  searchVisible.value = true;
  if (searchQuery.value) refreshSearch();
  void nextTick(() => {
    if (disposed || !props.active || document.activeElement !== origin) return;
    searchInputRef.value?.focus();
    searchInputRef.value?.select();
  });
}

function closeSearch(): void {
  searchVisible.value = false;
  searchAddon?.clearDecorations();
  term?.focus();
}

function onSearchKeydown(event: KeyboardEvent): void {
  if (event.isComposing || event.keyCode === 229) return;
  if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "f") {
    event.preventDefault();
    event.stopPropagation();
    openSearch();
    return;
  }
  if (event.key === "Enter" && event.target === searchInputRef.value && !event.ctrlKey && !event.metaKey && !event.altKey) {
    event.preventDefault();
    event.stopPropagation();
    if (event.shiftKey) findPrevious();
    else findNext();
    return;
  }
  if (event.key !== "Escape") return;
  event.preventDefault();
  event.stopPropagation();
  closeSearch();
}

watch(searchQuery, (query) => {
  if (!query) {
    searchAddon?.clearDecorations();
    term?.clearSelection();
    searchFound.value = undefined;
  } else {
    refreshSearch();
  }
});

function refreshSearch(preserveSelection = false): void {
  if (preserveSelection && term?.getSelection().toLowerCase() === searchQuery.value.toLowerCase()) return;
  searchFound.value = searchAddon?.findNext(searchQuery.value, { incremental: true });
}

function findNext(): void {
  if (searchQuery.value) searchFound.value = searchAddon?.findNext(searchQuery.value);
}

function findPrevious(): void {
  if (searchQuery.value) searchFound.value = searchAddon?.findPrevious(searchQuery.value);
}

function onContextMenu(event: MouseEvent | KeyboardEvent) {
  if (event instanceof KeyboardEvent && (event.isComposing || event.keyCode === 229 ||
    (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")))) return;
  emit("contextmenu", event);
}

defineExpose({
  input: () => term?.textarea,
  selection: () => term?.getSelection() ?? "",
  selectAll: () => term?.selectAll(),
  paste: (text: string) => { if (!disposed) term?.paste(text); },
  clear: () => term?.clear(),
  openSearch,
  focus: () => (searchInputRef.value ?? term)?.focus(),
});

onBeforeUnmount(() => {
  disposed = true;
  if (reconnectTimer !== undefined) clearTimeout(reconnectTimer);
  if (fitRaf !== undefined) cancelAnimationFrame(fitRaf);
  resizeObserver?.disconnect();
  themeObserver?.disconnect();
  connection.abort();
  webglAddon?.dispose();
  extensionLinks?.dispose();
  term?.dispose();
});
</script>

<template>
  <div v-show="active" class="relative h-full w-full overflow-hidden">
    <div
      v-if="searchVisible"
      role="search"
      aria-label="Terminal search"
      @keydown="onSearchKeydown"
      @contextmenu.stop
      class="terminal-search absolute right-3 top-2 z-10 flex items-center gap-1 rounded border border-[var(--border)] bg-[var(--bg)] px-2 py-1 text-xs shadow-md"
    >
      <input
        ref="searchInputRef"
        v-model="searchQuery"
        type="text"
        placeholder="Find"
        aria-label="Find in terminal"
        :aria-invalid="searchFound === false ? true : undefined"
        :aria-describedby="searchFound === false ? searchStatusId : undefined"
        :class="{ 'terminal-search-missing': searchFound === false }"
        spellcheck="false"
        autocapitalize="off"
        autocomplete="off"
        class="terminal-search-input bg-[var(--input)] text-[var(--fg)]"
      />
      <span v-if="searchFound === false" :id="searchStatusId" role="status" class="terminal-search-status">No results</span>
      <button
        type="button"
        class="terminal-search-action"
        title="Previous Match"
        aria-label="Previous Match"
        :disabled="!searchQuery || searchFound === false"
        @mousedown.prevent
        @click="findPrevious"
      >
        <span class="i-codicon-arrow-up h-4 w-4" aria-hidden="true" />
      </button>
      <button
        type="button"
        class="terminal-search-action"
        title="Next Match"
        aria-label="Next Match"
        :disabled="!searchQuery || searchFound === false"
        @mousedown.prevent
        @click="findNext"
      >
        <span class="i-codicon-arrow-down h-4 w-4" aria-hidden="true" />
      </button>
      <button
        type="button"
        class="terminal-search-action"
        title="Close"
        aria-label="Close terminal search"
        @click="closeSearch"
      >
        <span class="i-codicon-close h-4 w-4" aria-hidden="true" />
      </button>
    </div>
    <div ref="containerRef" class="h-full w-full overflow-hidden p-1.5"
      @contextmenu.capture="onContextMenu" @keydown.capture="onContextMenu" />
    <div v-if="connectionState !== 'connected'" role="status"
      class="pointer-events-none absolute bottom-2 left-2 flex items-center gap-1.5 rounded border border-[var(--border)] bg-[var(--bg)] px-2 py-1 text-xs text-[var(--muted)]">
      <span class="i-codicon-sync animate-spin h-3.5 w-3.5" aria-hidden="true" />
      {{ connectionState === 'connecting' ? 'Connecting to terminal…' : 'Reconnecting to terminal…' }}
    </div>
  </div>
</template>

<style scoped>
.terminal-search {
  box-sizing: border-box;
  flex-wrap: wrap;
  width: 300px;
  max-width: calc(100% - 24px);
}

.terminal-search-status {
  order: 1;
  flex-basis: 100%;
  color: var(--error-fg);
  white-space: nowrap;
}

.terminal-search-input {
  flex: 1;
  min-width: 0;
  width: 0;
  height: 24px;
  padding: 2px 6px;
  border: 1px solid var(--control-border);
  outline: none;
}

.terminal-search-action {
  display: flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  border-radius: 2px;
}

.terminal-search-missing {
  border-color: var(--error-border);
  background: var(--error-bg);
}

.terminal-search-action:not(:disabled):hover {
  background: var(--hover);
}

.terminal-search :is(input, button):focus-visible {
  outline: 1px solid var(--selection-border);
  outline-offset: -1px;
}
</style>
