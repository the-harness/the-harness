<!-- UI reference skill: vscode-ui; revision: 4378eb0b965339a354d357fcb5ae33d2e10bf20e; components: PanelTitle, List, IconButton. Adaptation: VS Code-style integrated terminal with top-right action bar and collapsible right-side terminal tabs list. -->
<script setup lang="ts">
import { computed, getCurrentScope, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";
import { UiTerminalService, type TerminalMenuContext } from "@harness/terminal/ui";
import { useService } from "@harness/ui-di";
import TerminalInstance from "./TerminalInstance.vue";
import { ContextMenu } from "@harness/ui-menu";

const props = defineProps<{ initialFocus?: Element | null }>();
const emit = defineEmits<{ emptyFocus: [] }>();
const terminal = useService(UiTerminalService);
const panelScope = getCurrentScope();
const panelRef = ref<HTMLElement>();
const NARROW_TABS_WIDTH = 46;
const WIDE_TABS_MIN_WIDTH = 80;
const MIDPOINT_TABS_WIDTH = (NARROW_TABS_WIDTH + WIDE_TABS_MIN_WIDTH) / 2;
const ACTIONBAR_MIN_WIDTH = 105;
const DEFAULT_TABS_WIDTH = 120;

const tabsWidth = ref(DEFAULT_TABS_WIDTH);
const resizingTabs = ref(false);
const isNarrowTabs = computed(() => tabsWidth.value <= MIDPOINT_TABS_WIDTH);
const showTabActions = computed(() => tabsWidth.value >= ACTIONBAR_MIN_WIDTH);

watch(
  isNarrowTabs,
  (narrow) => {
    terminal.narrowTabs.value = narrow;
  },
  { immediate: true },
);

onBeforeUnmount(() => {
  terminal.narrowTabs.value = false;
});

function clampTabsWidth(width: number): number {
  const panelWidth = panelRef.value?.clientWidth ?? 600;
  const max = Math.min(500, Math.max(180, Math.floor(panelWidth * 0.6)));
  return Math.min(max, Math.max(NARROW_TABS_WIDTH, Math.round(width)));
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
  const startWidth = tabsWidth.value;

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
  if (event.key === "ArrowLeft") {
    event.preventDefault();
    tabsWidth.value = snapTabsWidth(
      tabsWidth.value === NARROW_TABS_WIDTH ? WIDE_TABS_MIN_WIDTH : tabsWidth.value + 12,
    );
  } else if (event.key === "ArrowRight") {
    event.preventDefault();
    tabsWidth.value = snapTabsWidth(tabsWidth.value - 12);
  }
}
const instanceRefs = new Map<string, InstanceType<typeof TerminalInstance>>();
const contextMenu = ref<InstanceType<typeof ContextMenu>>();
const menuContext = shallowRef<Pick<TerminalMenuContext, "terminal" | "area" | "selection">>();
const menuGroups = computed(() => {
  const context = menuContext.value;
  if (!context || (context.terminal && !terminal.terminals.includes(context.terminal))) return [];
  const id = context.terminal?.id;
  return terminal.menu.resolve({
    ...context,
    instance: id ? instanceRefs.get(id) : undefined,
    showTabs: terminal.showTabs.value,
    create: createTerminal,
    focus: () => { if (id) selectTerminal(id); },
    kill: async () => { if (id) await killTerminal(id); },
    toggleTabs: () => { terminal.showTabs.value = !terminal.showTabs.value; },
  });
});

async function openMenu(terminalId: string | undefined, area: TerminalMenuContext["area"], event: MouseEvent | KeyboardEvent) {
  if (event.defaultPrevented || (event instanceof KeyboardEvent &&
    (event.isComposing || event.keyCode === 229 ||
      (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10"))))) return;
  const target = event.target;
  if (!(target instanceof HTMLElement)) return;
  menuContext.value = { terminal: terminal.terminals.find((item) => item.id === terminalId), area, selection: terminalId ? instanceRefs.get(terminalId)?.selection() ?? "" : "" };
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
  const id = terminal.activeId.value;
  return id ? instanceRefs.get(id) : undefined;
}

async function focusAfterAction(control: Element | null) {
  await nextTick();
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
  const control = document.activeElement;
  if (await terminal.create()) await focusAfterAction(control);
}

defineExpose({ createTerminal });

function selectTerminal(id: string) {
  const control = document.activeElement;
  terminal.select(id);
  void focusAfterAction(control);
}

async function killTerminal(id: string) {
  const control = document.activeElement;
  await terminal.kill(id);
  if (control && !control.isConnected && document.activeElement === document.body) {
    const instance = activeInstance();
    if (instance) instance.focus();
    else emit("emptyFocus");
  }
}

onMounted(async () => {
  const control = props.initialFocus === undefined ? document.activeElement : props.initialFocus;
  await terminal.refresh();
  if (panelScope?.active) {
    await terminal.ensureDefaultTerminal();
    await focusAfterAction(control);
  }
});
</script>

<template>
  <section ref="panelRef" class="panel-fill flex h-full w-full flex-col overflow-hidden"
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
            @click="terminal.error.value = null"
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
            @contextmenu="openMenu(item.id, 'content', $event)"
          />
          <div
            v-if="terminal.terminals.length === 0 && !terminal.loading.value"
            class="flex h-full items-center justify-center text-xs text-[var(--muted)]"
          >
            No active terminals
          </div>
        </div>
      </div>

      <aside
        v-if="terminal.showTabs.value"
        class="relative flex shrink-0 flex-col border-l border-[var(--border)] bg-[var(--raised)] py-0.5 overflow-y-auto"
        :style="{ width: `${tabsWidth}px` }"
      >
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize terminal tabs"
          :aria-valuenow="tabsWidth"
          :aria-valuemin="NARROW_TABS_WIDTH"
          tabindex="0"
          class="absolute inset-y-0 -left-[2px] z-10 w-[5px] cursor-col-resize select-none touch-none transition-colors hover:bg-[var(--accent)] focus-visible:bg-[var(--accent)] focus-visible:outline-none"
          :class="{ 'bg-[var(--accent)]': resizingTabs }"
          @pointerdown="startTabsResize"
          @keydown="onTabsSashKeydown"
          @dblclick="tabsWidth = tabsWidth === NARROW_TABS_WIDTH ? DEFAULT_TABS_WIDTH : NARROW_TABS_WIDTH"
        />
        <div
          v-for="item in terminal.terminals"
          :key="item.id"
          @contextmenu="openMenu(item.id, 'tab', $event)"
          @keydown="openMenu(item.id, 'tab', $event)"
          role="group"
          :aria-label="item.title"
          class="group flex h-6 w-full items-center border-l-2 text-xs transition-colors"
          :class="[
            isNarrowTabs ? 'justify-center px-1' : 'px-2',
            terminal.activeId.value === item.id
              ? 'border-[var(--accent)] bg-[var(--active-selection)] text-[var(--fg)]'
              : 'border-transparent text-[var(--muted)] hover:bg-[var(--hover)] hover:text-[var(--fg)]',
          ]"
        >
          <button
            type="button"
            class="flex h-full min-w-0 items-center text-left"
            :class="isNarrowTabs ? 'justify-center' : 'flex-1 gap-1.5'"
            :title="item.title"
            :aria-pressed="terminal.activeId.value === item.id"
            @click="selectTerminal(item.id)"
          >
            <span class="i-codicon-terminal h-3.5 w-3.5 shrink-0 opacity-80" aria-hidden="true" />
            <template v-if="!isNarrowTabs">
              <span class="min-w-0 flex-1 truncate">{{ item.title }}</span>
              <span v-if="item.exited" class="text-[10px] opacity-55">exited</span>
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
    <ContextMenu ref="contextMenu" label="Terminal actions" :groups="menuGroups"
      :on-error="(error) => { terminal.error.value = error instanceof Error ? error.message : String(error); }" />
  </section>
</template>
