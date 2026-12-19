<script setup lang="ts">
import { computed, onScopeDispose, ref, useAttrs, watch } from "vue";
import { IconButton } from "@harness/ui-components-base";
import { useService } from "@harness/ui-di";
import { UiNotificationService } from "@harness/ui-notifications";
import { TableNode } from "markstream-vue";

defineOptions({ inheritAttrs: false });

const props = defineProps<{
  node: {
    type: "table";
    raw: string;
    loading: boolean;
    header: { cells: { raw: string; align?: "left" | "right" | "center" }[] };
    rows: { cells: { raw: string }[] }[];
  };
  indexKey?: string | number;
  isDark?: boolean;
  typewriter?: boolean;
  fade?: boolean;
  customId?: string;
  showTooltips?: boolean;
}>();

const attrs = useAttrs();
const notifications = useService(UiNotificationService);

const shell = ref<HTMLElement>();
const wide = ref(false);
const canWiden = ref(false);
const fadeStart = ref(false);
const fadeEnd = ref(false);
const wideMaxWidth = ref<number>();
const copiedKind = ref<"md" | "csv">();

let copiedTimer: ReturnType<typeof setTimeout> | undefined;
onScopeDispose(() => clearTimeout(copiedTimer));

function getWrapper(): HTMLElement | null {
  return shell.value?.querySelector<HTMLElement>(".table-node-wrapper") ?? null;
}

function getTable(): HTMLTableElement | null {
  return shell.value?.querySelector<HTMLTableElement>("table") ?? null;
}

function updateScrollState() {
  const wrapper = getWrapper();
  if (!wrapper) {
    fadeStart.value = false;
    fadeEnd.value = false;
    canWiden.value = false;
    return;
  }
  const maxScroll = wrapper.scrollWidth - wrapper.clientWidth;
  fadeStart.value = wrapper.scrollLeft > 2;
  fadeEnd.value = maxScroll - wrapper.scrollLeft > 2;

  const host = shell.value?.closest<HTMLElement>(".transcript")
    ?? shell.value?.closest<HTMLElement>(".markdown");
  const hostWidth = host ? host.clientWidth - 36 : undefined;
  wideMaxWidth.value = hostWidth && hostWidth > 0 ? hostWidth : undefined;
  const baseWidth = shell.value?.parentElement?.clientWidth ?? wrapper.clientWidth;
  canWiden.value = Boolean(
    wide.value || (wideMaxWidth.value && wideMaxWidth.value > baseWidth + 40 && wrapper.scrollWidth > baseWidth + 4),
  );
  if (!canWiden.value) wide.value = false;
}

watch(
  shell,
  (el, _, onCleanup) => {
    if (!el) return;
    const wrapper = getWrapper();
    let rafId: number | undefined;
    const scheduleUpdate = () => {
      if (typeof requestAnimationFrame !== "function") {
        updateScrollState();
        return;
      }
      if (rafId !== undefined) return;
      rafId = requestAnimationFrame(() => {
        rafId = undefined;
        updateScrollState();
      });
    };
    const observer = new ResizeObserver(scheduleUpdate);
    if (wrapper) {
      observer.observe(wrapper);
      wrapper.addEventListener("scroll", scheduleUpdate, { passive: true });
    } else {
      observer.observe(el);
    }
    const table = getTable();
    if (table) observer.observe(table);
    onCleanup(() => {
      if (rafId !== undefined && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(rafId);
      }
      observer.disconnect();
      wrapper?.removeEventListener("scroll", scheduleUpdate);
    });
  },
  { flush: "post" },
);

function tableRowsFromDom(table: HTMLTableElement): string[][] {
  return Array.from(table.querySelectorAll("tr")).map((row) =>
    Array.from(row.querySelectorAll("th, td")).map((cell) => {
      const content = cell.cloneNode(true) as HTMLElement;
      for (const formula of content.querySelectorAll<HTMLElement>("[data-copy-math]")) {
        formula.replaceWith(document.createTextNode(formula.dataset.copyMath ?? ""));
      }
      for (const image of content.querySelectorAll<HTMLElement>("[data-copy-image]")) {
        image.replaceWith(document.createTextNode(image.dataset.copyImage ?? ""));
      }
      for (const image of content.querySelectorAll("img")) {
        image.replaceWith(document.createTextNode(image.alt));
      }
      for (const lineBreak of content.querySelectorAll("br")) lineBreak.replaceWith("\n");
      return content.textContent ?? "";
    }),
  );
}

function serializeMarkdown(): string {
  const row = (cells: readonly { raw: string }[]) =>
    `| ${cells.map((cell) => cell.raw.replaceAll("|", "\\|")).join(" | ")} |`;
  const separator = props.node.header.cells.map((cell) => ({
    raw: cell.align === "center" ? ":---:" : cell.align === "right" ? "---:" : cell.align === "left" ? ":---" : "---",
  }));
  return [row(props.node.header.cells), row(separator), ...props.node.rows.map((item) => row(item.cells))].join("\n");
}

function serializeCsv(table: HTMLTableElement): string {
  return tableRowsFromDom(table)
    .map((row) =>
      row
        .map((cell) =>
          /[",\r\n]/.test(cell) ? `"${cell.replaceAll('"', '""')}"` : cell,
        )
        .join(","),
    )
    .join("\n");
}

async function copyAs(kind: "md" | "csv") {
  const table = getTable();
  const text =
    kind === "csv"
      ? table
        ? serializeCsv(table)
        : ""
      : serializeMarkdown();
  if (!text) return;
  try {
    await navigator.clipboard.writeText(text);
    copiedKind.value = kind;
    clearTimeout(copiedTimer);
    copiedTimer = setTimeout(() => {
      copiedKind.value = undefined;
    }, 1500);
  } catch {
    notifications.error("Clipboard is not available in this browser");
  }
}

function resizeWithKeyboard(event: KeyboardEvent) {
  const handle = event.target;
  if (!(handle instanceof HTMLButtonElement) || !handle.classList.contains("table-node__resize-handle")) return;
  if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
  const table = getTable();
  const header = handle.closest("th");
  if (!table || !header) return;
  const headers = Array.from(table.querySelectorAll<HTMLTableCellElement>("thead th"));
  const index = headers.indexOf(header);
  if (index < 0 || index + 1 >= headers.length) return;
  const widths = headers.map(cell => cell.getBoundingClientRect().width);
  const total = widths[index]! + widths[index + 1]!;
  const minimum = Math.min(48, total / 2);
  const change = (event.key === "ArrowRight" ? 1 : -1) * (event.shiftKey ? 40 : 10);
  widths[index] = Math.max(minimum, Math.min(total - minimum, widths[index]! + change));
  widths[index + 1] = total - widths[index]!;
  event.preventDefault();
  table.style.tableLayout = "fixed";
  table.style.width = `${widths.reduce((sum, width) => sum + width, 0)}px`;
  const columns = table.querySelectorAll<HTMLTableColElement>("colgroup col");
  headers.forEach((cell, index) => {
    cell.style.width = `${widths[index]}px`;
    if (columns[index]) columns[index]!.style.width = `${widths[index]}px`;
  });
  updateScrollState();
}

const shellStyle = computed(() =>
  wide.value && wideMaxWidth.value
    ? { "--md-table-wide-max": `${wideMaxWidth.value}px` }
    : undefined,
);
</script>

<template>
  <div
    ref="shell"
    class="md-table-shell"
    :class="{
      'is-wide': wide,
      'fade-start': fadeStart,
      'fade-end': fadeEnd,
    }"
    :style="shellStyle"
    @keydown="resizeWithKeyboard"
  >
    <div class="md-table-actions" role="toolbar" aria-label="Table actions">
      <IconButton
        v-if="canWiden"
        :icon="wide ? 'i-codicon-screen-normal' : 'i-codicon-screen-full'"
        :label="wide ? 'Restore table width' : 'Widen table'"
        :active="wide"
        @click="wide = !wide"
      />
      <IconButton
        :icon="copiedKind === 'md' ? 'i-codicon-check' : 'i-codicon-copy'"
        :label="copiedKind === 'md' ? 'Markdown copied' : 'Copy as Markdown'"
        @click="copyAs('md')"
      />
      <IconButton
        :icon="copiedKind === 'csv' ? 'i-codicon-check' : 'i-codicon-table'"
        :label="copiedKind === 'csv' ? 'CSV copied' : 'Copy as CSV'"
        @click="copyAs('csv')"
      />
    </div>
    <span class="sr-only" role="status">{{ copiedKind === "md" ? "Markdown copied" : copiedKind === "csv" ? "CSV copied" : "" }}</span>
    <TableNode v-bind="{ ...attrs, ...props }" />
  </div>
</template>
