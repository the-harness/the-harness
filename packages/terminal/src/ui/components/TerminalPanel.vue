<!-- UI reference skill: vscode-ui; revision: 4378eb0b965339a354d357fcb5ae33d2e10bf20e; components: PanelTitle, List, IconButton. Adaptation: VS Code-style integrated terminal with top-right action bar and collapsible right-side terminal tabs list. -->
<script setup lang="ts">
import { computed, getCurrentScope, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";
import { UiTerminalService, type TerminalMenuContext } from "@harness/terminal/ui";
import { watchSyncEffect } from "reactivity";
import { useScope } from "@harness/ui-di";
import TerminalInstance from "./TerminalInstance.vue";
import { ContextMenu } from "@harness/ui-menu";

const props = defineProps<{ initialFocus?: Element | null }>();
const emit = defineEmits<{ emptyFocus: [] }>();
const scope = useScope();
const terminal = shallowRef(scope.get(UiTerminalService));
const stopServiceWatch = watchSyncEffect(() => { terminal.value = scope.get(UiTerminalService); });
onBeforeUnmount(stopServiceWatch);
const panelScope = getCurrentScope();
const panelRef = ref<HTMLElement>();
const tabsRef = ref<HTMLElement>();
const initializing = ref(true);
const NARROW_TABS_WIDTH = 46;
const WIDE_TABS_MIN_WIDTH = 80;
const MIDPOINT_TABS_WIDTH = (NARROW_TABS_WIDTH + WIDE_TABS_MIN_WIDTH) / 2;
const ACTIONBAR_MIN_WIDTH = 105;
const DEFAULT_TABS_WIDTH = 120;
const TERMINAL_MIN_WIDTH = 160;

const tabsWidth = ref(DEFAULT_TABS_WIDTH);
const panelWidth = ref(600);
const maxTabsWidth = computed(() => Math.max(
  NARROW_TABS_WIDTH,
  Math.min(500, Math.floor(panelWidth.value * 0.6), panelWidth.value - TERMINAL_MIN_WIDTH),
));
const visibleTabsWidth = computed(() => clampTabsWidth(tabsWidth.value));
let actionRevision = 0;
let panelObserver: ResizeObserver | undefined;
const resizingTabs = ref(false);
const isNarrowTabs = computed(() => visibleTabsWidth.value <= MIDPOINT_TABS_WIDTH);
const showTabActions = computed(() => visibleTabsWidth.value >= ACTIONBAR_MIN_WIDTH);

watch(
  [isNarrowTabs, terminal],
  ([narrow]) => {
    terminal.value.narrowTabs.value = narrow;
  },
  { immediate: true },
);

onBeforeUnmount(() => {
  panelObserver?.disconnect();
  terminal.value.narrowTabs.value = false;
});

function clampTabsWidth(width: number): number {
  return Math.min(maxTabsWidth.value, Math.max(NARROW_TABS_WIDTH, Math.round(width)));
}

function snapTabsWidth(width: number): number {
  const clamped = clampTabsWidth(width);
  if (clamped < MIDPOINT_TABS_WIDTH) return NARROW_TABS_WIDTH;
  if (clamped < WIDE_TABS_MIN_WIDTH) return WIDE_TABS_MIN_WIDTH;
  return clamped;
}

function startTabsResize(event: PointerEvent) {
  if (event.button !== 0) return;
  const target = event.currentTarget as HTMLElement | null;
  if (!target) return;
  event.preventDefault();
  target.setPointerCapture(event.pointerId);
  resizingTabs.value = true;
  const startX = event.clientX;
  const startWidth = visibleTabsWidth.value;

  const onMove = (moveEvent: PointerEvent) => {
    tabsWidth.value = clampTabsWidth(startWidth + (startX - moveEvent.clientX));
  };
  const onStop = () => {
    resizingTabs.value = false;
    tabsWidth.value = snapTabsWidth(tabsWidth.value);
    target.removeEventListener("pointermove", onMove);
    target.removeEventListener("pointerup", onStop);
    target.removeEventListener("pointercancel", onStop);
  };
  target.addEventListener("pointermove", onMove);
  target.addEventListener("pointerup", onStop);
  target.addEventListener("pointercancel", onStop);
}

function onTabsSashKeydown(event: KeyboardEvent) {
  if (event.defaultPrevented || event.isComposing || event.keyCode === 229 ||
    event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  if (event.key === "ArrowLeft") {
    event.preventDefault();
    tabsWidth.value = snapTabsWidth(
      visibleTabsWidth.value === NARROW_TABS_WIDTH ? WIDE_TABS_MIN_WIDTH : visibleTabsWidth.value + 12,
    );
  } else if (event.key === "ArrowRight") {
    event.preventDefault();
    tabsWidth.value = visibleTabsWidth.value <= WIDE_TABS_MIN_WIDTH
      ? NARROW_TABS_WIDTH
      : snapTabsWidth(visibleTabsWidth.value - 12);
  } else if (event.key === "Home" || event.key === "End") {
    event.preventDefault();
    tabsWidth.value = event.key === "Home" ? NARROW_TABS_WIDTH : maxTabsWidth.value;
  }
}

function tabButton(id: string) {
  return Array.from(tabsRef.value?.querySelectorAll<HTMLButtonElement>("[data-terminal-tab]") ?? [])
    .find((button) => button.dataset.terminalTab === id);
}

function onTabsKeydown(event: KeyboardEvent) {
  if (event.defaultPrevented || event.isComposing || event.keyCode === 229 ||
    event.altKey || event.ctrlKey || event.metaKey || event.shiftKey ||
    !(event.target instanceof HTMLElement)) return;
  const button = event.target.closest<HTMLButtonElement>("[data-terminal-tab]");
  if (!button) return;
  const index = terminal.value.terminals.findIndex((item) => item.id === button.dataset.terminalTab);
  let next = index;
  if (event.key === "ArrowDown") next = Math.min(terminal.value.terminals.length - 1, index + 1);
  else if (event.key === "ArrowUp") next = Math.max(0, index - 1);
  else if (event.key === "Home") next = 0;
  else if (event.key === "End") next = terminal.value.terminals.length - 1;
  else return;
  const item = terminal.value.terminals[next];
  if (!item) return;
  event.preventDefault();
  event.stopPropagation();
  terminal.value.select(item.id);
  tabButton(item.id)?.focus();
}

watch([() => terminal.value.activeId.value, () => terminal.value.showTabs.value], async ([id]) => {
  await nextTick();
  if (id) tabButton(id)?.scrollIntoView({ block: "nearest", inline: "nearest" });
}, { flush: "post" });
const instanceRefs = new Map<string, InstanceType<typeof TerminalInstance>>();
const contextMenu = ref<InstanceType<typeof ContextMenu>>();
const menuContext = shallowRef<Pick<TerminalMenuContext, "terminal" | "area" | "selection">>();
const menuGroups = computed(() => {
  const context = menuContext.value;
  if (!context || (context.terminal && !terminal.value.terminals.includes(context.terminal))) return [];
  const id = context.terminal?.id;
  return terminal.value.menu.resolve({
    ...context,
    instance: id ? instanceRefs.get(id) : undefined,
    showTabs: terminal.value.showTabs.value,
    create: createTerminal,
    focus: () => { if (id) selectTerminal(id); },
    kill: async () => { if (id) await killTerminal(id); },
    toggleTabs: () => { terminal.value.showTabs.value = !terminal.value.showTabs.value; },
  });
});

async function openMenu(terminalId: string | undefined, area: TerminalMenuContext["area"], event: MouseEvent | KeyboardEvent) {
  if (event.defaultPrevented || (event instanceof KeyboardEvent &&
    (event.isComposing || event.keyCode === 229 ||
      (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10"))))) return;
  const target = event.target;
  if (!(target instanceof HTMLElement)) return;
  menuContext.value = { terminal: terminal.value.terminals.find((item) => item.id === terminalId), area, selection: terminalId ? instanceRefs.get(terminalId)?.selection() ?? "" : "" };
  if (!menuGroups.value.length) return;
  event.preventDefault();
  event.stopPropagation();
  const returnFocus = area === "content"
    ? instanceRefs.get(terminalId!)?.input()
    : target.closest<HTMLElement>("button") ?? undefined;
  await nextTick();
  contextMenu.value?.show(event instanceof MouseEvent ? event : target, returnFocus);
}


function setInstanceRef(id: string, el: unknown): void {
  if (el) {
    instanceRefs.set(id, el as InstanceType<typeof TerminalInstance>);
  } else {
    instanceRefs.delete(id);
  }
}

function activeInstance() {
  const id = terminal.value.activeId.value;
  return id ? instanceRefs.get(id) : undefined;
}

async function focusAfterAction(control: Element | null, owner = terminal.value, id = owner.activeId.value) {
  await nextTick();
  if (terminal.value !== owner || owner.activeId.value !== id) return;
  const panel = panelRef.value;
  if (!panelScope?.active || !panel?.getClientRects().length || panel.closest("[inert]")) return;
  const group = panel.closest(".dv-groupview");
  if (group && !group.classList.contains("dv-active-group")) return;
  if (
    document.activeElement === control ||
    (control && !control.isConnected && document.activeElement === document.body)
  ) {
    activeInstance()?.focus();
  }
}

async function createTerminal() {
  const revision = ++actionRevision;
  const control = document.activeElement;
  const owner = terminal.value;
  const created = await owner.create();
  if (revision === actionRevision && created && owner.activeId.value === created.id) await focusAfterAction(control, owner, created.id);
}

defineExpose({ createTerminal });

function selectTerminal(id: string) {
  actionRevision += 1;
  const control = document.activeElement;
  terminal.value.select(id);
  void focusAfterAction(control);
}

async function killTerminal(id: string) {
  const control = document.activeElement;
  const owner = terminal.value;
  try {
    await owner.kill(id);
    if (terminal.value !== owner) return;
  } catch (error) {
    if (terminal.value !== owner) return;
    terminal.value.error.value = error instanceof Error ? error.message : String(error);
    return;
  }
  if (control && !control.isConnected && document.activeElement === document.body) {
    const instance = activeInstance();
    if (instance) instance.focus();
    else emit("emptyFocus");
  }
}

function dismissError() {
  const control = document.activeElement;
  terminal.value.error.value = null;
  void focusAfterAction(control);
}

async function refreshTerminals() {
  const control = document.activeElement;
  const owner = terminal.value;
  await owner.refresh();
  if (terminal.value !== owner) return;
  if (control && !control.isConnected && document.activeElement === document.body) {
    const instance = activeInstance();
    if (instance) instance.focus();
    else emit("emptyFocus");
  }
}

onMounted(() => {
  const panel = panelRef.value;
  if (panel) {
    panelWidth.value = panel.clientWidth;
    panelObserver = new ResizeObserver(() => { panelWidth.value = panel.clientWidth; });
    panelObserver.observe(panel);
  }
});

watch(terminal, async (owner, _previous, onCleanup) => {
  let current = true;
  onCleanup(() => { current = false; });
  initializing.value = true;
  const revision = actionRevision;
  const control = props.initialFocus === undefined ? document.activeElement : props.initialFocus;
  try {
    await owner.refresh();
  } finally {
    if (current) initializing.value = false;
  }
  if (!current || !panelScope?.active || owner.error.value) return;
  await owner.ensureDefaultTerminal();
  if (current && revision === actionRevision) await focusAfterAction(control, owner);
}, { immediate: true });
</script>

<template>
  <section ref="panelRef" class="panel-fill flex h-full w-full flex-col overflow-hidden"
    :aria-busy="initializing || terminal.loading.value"
    @contextmenu="openMenu(undefined, 'panel', $event)"
    @keydown="openMenu(undefined, 'panel', $event)">
    <div class="flex min-h-0 flex-1 overflow-hidden">
      <div class="relative flex min-w-0 flex-1 flex-col overflow-hidden">
        <div
          v-if="terminal.error.value"
          role="alert"
          class="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--error-border)] bg-[var(--error-bg)] px-2.5 py-1 text-xs text-[var(--error-fg)]"
        >
          <span class="flex min-w-0 items-center gap-1.5">
            <span class="i-codicon-error shrink-0 text-sm text-[var(--red)]" aria-hidden="true" />
            <span class="truncate">{{ terminal.error.value }}</span>
          </span>
          <button
            type="button"
            class="shrink-0 hover:opacity-80"
            aria-label="Dismiss terminal error"
            @click="dismissError"
          >
            <span class="i-codicon-close block h-3.5 w-3.5" />
          </button>
        </div>

        <div class="relative min-h-0 flex-1 overflow-hidden">
          <TerminalInstance
            v-for="item in terminal.terminals"
            :key="item.id"
            :ref="(el) => setInstanceRef(item.id, el)"
            :terminal-id="item.id"
            :provide-links="terminal.provideLinks"
            :active="terminal.activeId.value === item.id"
            @exited="(code) => terminal.markExited(item.id, code)"
            @unavailable="refreshTerminals"
            @contextmenu="openMenu(item.id, 'content', $event)"
          />
          <div
            v-if="terminal.terminals.length === 0"
            role="status"
            class="flex h-full items-center justify-center text-xs text-[var(--muted)]"
          >
            <span v-if="initializing || terminal.loading.value" class="flex items-center gap-1.5">
              <span class="i-codicon-loading animate-spin h-3.5 w-3.5" aria-hidden="true" />
              Loading terminals…
            </span>
            <span v-else>No active terminals</span>
          </div>
        </div>
      </div>

      <div
        v-if="terminal.showTabs.value"
        class="relative shrink-0 border-l border-[var(--border)] bg-[var(--raised)]"
        :style="{ width: `${visibleTabsWidth}px` }"
      >
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize terminal tabs"
          :aria-valuenow="visibleTabsWidth"
          :aria-valuemin="NARROW_TABS_WIDTH"
          :aria-valuemax="maxTabsWidth"
          tabindex="0"
          class="absolute inset-y-0 -left-[2px] z-10 w-[5px] cursor-col-resize select-none touch-none transition-colors hover:bg-[var(--accent)] focus-visible:bg-[var(--accent)] focus-visible:outline-none"
          :class="{ 'bg-[var(--accent)]': resizingTabs }"
          @pointerdown="startTabsResize"
          @keydown="onTabsSashKeydown"
          @dblclick="tabsWidth = isNarrowTabs ? DEFAULT_TABS_WIDTH : NARROW_TABS_WIDTH"
        />
        <aside ref="tabsRef" aria-label="Terminal tabs"
          class="flex h-full flex-col overflow-y-auto py-0.5" @keydown="onTabsKeydown">
          <div
            v-for="item in terminal.terminals"
            :key="item.id"
            @contextmenu="openMenu(item.id, 'tab', $event)"
            @keydown="openMenu(item.id, 'tab', $event)"
            role="group"
            :aria-label="item.title"
            class="group flex h-6 w-full shrink-0 items-center border-l-2 text-xs transition-colors"
            :class="[
              isNarrowTabs ? 'justify-center px-1' : 'px-2',
              terminal.activeId.value === item.id
                ? 'border-[var(--accent)] bg-[var(--active-selection)] text-[var(--fg)]'
                : 'border-transparent text-[var(--muted)] hover:bg-[var(--hover)] hover:text-[var(--fg)]',
            ]"
          >
            <button
              type="button"
              :data-terminal-tab="item.id"
              class="flex h-full min-w-0 items-center text-left"
              :class="isNarrowTabs ? 'flex-1 justify-center' : 'flex-1 gap-1.5'"
              :title="item.exited ? `${item.title} — exited with code ${item.exitCode ?? 0}` : item.title"
              :aria-pressed="terminal.activeId.value === item.id"
              @click="selectTerminal(item.id)"
            >
              <span class="h-3.5 w-3.5 shrink-0 opacity-80"
                :class="item.exited && item.exitCode ? 'i-codicon-error text-[var(--red)]' : 'i-codicon-terminal'"
                aria-hidden="true" />
              <template v-if="!isNarrowTabs">
                <span class="min-w-0 flex-1 truncate">{{ item.title }}</span>
                <span v-if="item.exited" class="shrink-0 text-[10px]"
                  :class="item.exitCode ? 'text-[var(--red)]' : 'text-[var(--muted)]'">exited</span>
              </template>
            </button>
            <button
              v-if="showTabActions"
              type="button"
              class="flex h-5 w-5 shrink-0 items-center justify-center rounded opacity-0 group-hover:opacity-80 group-focus-within:opacity-100 hover:bg-[var(--hover)] hover:text-[var(--red)]"
              aria-label="Kill Terminal"
              title="Kill Terminal"
              @click="killTerminal(item.id)"
            >
              <span class="i-codicon-trash h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
        </aside>
      </div>
    </div>
    <ContextMenu ref="contextMenu" label="Terminal actions" :groups="menuGroups"
      :on-error="(error) => { terminal.error.value = error instanceof Error ? error.message : String(error); }" />
  </section>
</template>
