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
    header: unknown;
    rows: unknown[];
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

  const host = shell.value?.closest<HTMLElement>(".transcript, .markdown");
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
    const observer = new ResizeObserver(updateScrollState);
    observer.observe(el);
    if (wrapper) {
      observer.observe(wrapper);
      wrapper.addEventListener("scroll", updateScrollState, { passive: true });
    }
    const table = getTable();
    if (table) observer.observe(table);
    updateScrollState();
    onCleanup(() => {
      observer.disconnect();
      wrapper?.removeEventListener("scroll", updateScrollState);
    });
  },
  { flush: "post" },
);

function tableRowsFromDom(table: HTMLTableElement): string[][] {
  return Array.from(table.querySelectorAll("tr")).map((row) =>
    Array.from(row.querySelectorAll("th, td")).map((cell) =>
      (cell.textContent ?? "").replace(/\s+/g, " ").trim(),
    ),
  );
}

function serializeMarkdown(table: HTMLTableElement): string {
  const rows = tableRowsFromDom(table);
  if (rows.length === 0) return props.node.raw;
  const cols = Math.max(...rows.map((r) => r.length));
  const padRow = (cells: string[]) =>
    `| ${Array.from({ length: cols }, (_, i) => (cells[i] ?? "").replace(/\|/g, "\\|")).join(" | ")} |`;
  const [header, ...body] = rows;
  const separator = `| ${Array.from({ length: cols }, () => "---").join(" | ")} |`;
  return [padRow(header!), separator, ...body.map(padRow)].join("\n");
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
      : table
        ? serializeMarkdown(table)
        : props.node.raw;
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
  >
    <div class="md-table-actions" role="toolbar" aria-label="Table actions">
      <IconButton
        v-if="canWiden"
        :icon="wide ? 'i-codicon-screen-normal' : 'i-codicon-screen-full'"
        :label="wide ? 'Restore table width' : 'Widen table'"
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
    <TableNode v-bind="{ ...attrs, ...props }" />
  </div>
</template>
