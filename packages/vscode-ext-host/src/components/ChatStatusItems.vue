<script setup lang="ts">
import { computed, defineComponent, h, onBeforeUnmount, ref, shallowRef, watch } from "vue";
import { useService } from "@harness/ui-di";
import { UiNotificationService } from "@harness/ui-notifications";
import { ExtensionHostClientService } from "../client.ts";

type CodiconMap = Record<string, { body: string; width?: number; height?: number }>;

const props = defineProps<{ sessionId?: string }>();
const client = useService(ExtensionHostClientService);
const notifications = useService(UiNotificationService);
const items = computed(() => (props.sessionId ? [...client.chatStatusItems.values()] : []));
const icons = shallowRef<CodiconMap | undefined>(undefined);
let iconsPromise: Promise<void> | undefined;

function ensureIcons() {
  if (iconsPromise || icons.value) return;
  iconsPromise = import("@iconify-json/codicon/icons.json").then((mod) => {
    icons.value = mod.default.icons as CodiconMap;
  });
}

const badgeEl = ref<HTMLButtonElement>();
const popoverEl = ref<HTMLElement>();
const open = ref(false);
const popoverStyle = ref<Record<string, string>>({});

const hasSpinning = computed(() =>
  items.value.some(
    (item) =>
      item.description.includes("~spin)") || (item.detail?.includes("~spin)") ?? false),
  ),
);

function updatePopoverPosition() {
  const rect = badgeEl.value?.getBoundingClientRect();
  if (!rect) return;
  const bottom = Math.max(8, window.innerHeight - rect.top + 6);
  const right = Math.max(8, window.innerWidth - rect.right);
  const maxHeight = Math.max(120, Math.min(320, rect.top - 16));
  popoverStyle.value = {
    position: "fixed",
    bottom: `${bottom}px`,
    right: `${right}px`,
    maxHeight: `${maxHeight}px`,
  };
}

function onDocumentPointerDown(event: PointerEvent) {
  if (!open.value) return;
  const target = event.target;
  if (target instanceof Node && (badgeEl.value?.contains(target) || popoverEl.value?.contains(target))) {
    return;
  }
  open.value = false;
}

function onDocumentKeyDown(event: KeyboardEvent) {
  if (open.value && event.key === "Escape") {
    event.preventDefault();
    open.value = false;
  }
}

watch(open, (isOpen) => {
  if (typeof document === "undefined") return;
  if (isOpen) {
    ensureIcons();
    updatePopoverPosition();
    document.addEventListener("pointerdown", onDocumentPointerDown, true);
    document.addEventListener("keydown", onDocumentKeyDown);
    window.addEventListener("resize", updatePopoverPosition);
    window.addEventListener("scroll", updatePopoverPosition, true);
  } else {
    document.removeEventListener("pointerdown", onDocumentPointerDown, true);
    document.removeEventListener("keydown", onDocumentKeyDown);
    window.removeEventListener("resize", updatePopoverPosition);
    window.removeEventListener("scroll", updatePopoverPosition, true);
  }
});

onBeforeUnmount(() => {
  if (typeof document === "undefined") return;
  document.removeEventListener("pointerdown", onDocumentPointerDown, true);
  document.removeEventListener("keydown", onDocumentKeyDown);
  window.removeEventListener("resize", updatePopoverPosition);
  window.removeEventListener("scroll", updatePopoverPosition, true);
});

async function openLink(link: string) {
  try {
    await client.openChatStatusLink(link);
  } catch (error) {
    notifications.error(error instanceof Error ? error.message : String(error));
  }
}

const StatusText = defineComponent({
  props: { text: { type: String, required: true } },
  setup(value) {
    return () => {
      const parts = [];
      let offset = 0;
      for (const match of value.text.matchAll(
        /\$\(([a-z0-9-]+)(~spin)?\)|\[([^\]\n]+)\]\(([^)\s]+)\)/g,
      )) {
        parts.push(value.text.slice(offset, match.index));
        const icon = match[1] ? icons.value?.[match[1]] : undefined;
        if (icon) {
          parts.push(
            h("svg", {
              viewBox: `0 0 ${icon.width ?? 16} ${icon.height ?? 16}`,
              width: "1em",
              height: "1em",
              fill: "currentColor",
              "aria-hidden": "true",
              class: { "status-icon-spin": !!match[2] },
              innerHTML: icon.body,
            }),
          );
        } else if (match[3]) {
          parts.push(
            h(
              "button",
              {
                type: "button",
                class: "status-link",
                onClick: () => openLink(match[4]!),
              },
              match[3],
            ),
          );
        } else parts.push(match[0]);
        offset = match.index + match[0].length;
      }
      parts.push(value.text.slice(offset));
      return h("span", { class: "status-text" }, parts);
    };
  },
});
</script>

<template>
  <div v-if="items.length" class="chat-status-anchor">
    <button
      ref="badgeEl"
      type="button"
      class="chat-status-badge"
      :class="{ active: open }"
      aria-label="Toggle chat extension status"
      :aria-expanded="open"
      aria-haspopup="dialog"
      :title="`Extension status (${items.length})`"
      @click="open = !open"
    >
      <span
        :class="hasSpinning ? 'i-codicon-sync status-icon-spin' : 'i-codicon-sparkle'"
        aria-hidden="true"
      />
      <span class="chat-status-count">{{ items.length }}</span>
    </button>
    <Teleport to="body">
      <div
        v-if="open"
        ref="popoverEl"
        class="chat-status-popover"
        :style="popoverStyle"
        role="status"
        aria-label="Chat extension status"
      >
        <div class="chat-status-popover-header">
          <span>Extension Status</span>
          <button
            type="button"
            class="chat-status-close"
            aria-label="Close extension status"
            @click="open = false"
          >
            <span class="i-codicon-close" aria-hidden="true" />
          </button>
        </div>
        <div class="chat-status-list">
          <div v-for="item in items" :key="item.key" class="chat-status-item">
            <div class="chat-status-item-main">
              <strong v-if="typeof item.title === 'string'" class="chat-status-title">{{ item.title }}</strong>
              <button
                v-else
                type="button"
                class="status-link chat-status-title"
                :title="item.title.helpText"
                @click="openLink(item.title.link)"
              >
                {{ item.title.label }}
              </button>
              <StatusText :text="item.description" :title="item.tooltip" />
            </div>
            <StatusText
              v-if="item.detail"
              class="status-detail"
              :text="item.detail"
            />
          </div>
        </div>
      </div>
    </Teleport>
  </div>
  <slot />
</template>

<style scoped>
.chat-status-anchor {
  position: relative;
  display: inline-flex;
  align-items: center;
}

.chat-status-badge {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 22px;
  padding: 0 7px;
  border: 1px solid var(--border);
  border-radius: 11px;
  background: var(--surface);
  color: var(--muted);
  font-size: 11px;
  line-height: 1;
  cursor: pointer;
}

.chat-status-badge:hover,
.chat-status-badge.active {
  background: var(--hover);
  color: var(--fg);
  border-color: var(--control-border, var(--border));
}

.chat-status-badge:focus-visible {
  outline: 1px solid var(--selection-border, var(--accent));
  outline-offset: -1px;
}

.chat-status-count {
  font-variant-numeric: tabular-nums;
}

.chat-status-popover {
  position: fixed;
  z-index: 2500;
  width: min(320px, calc(100vw - 24px));
  overflow-y: auto;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--raised, var(--surface));
  color: var(--fg);
  box-shadow: 0 6px 20px var(--shadow, rgba(0, 0, 0, 0.25));
  font-size: 12px;
  line-height: 18px;
}

.chat-status-popover-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 6px 8px 6px 10px;
  border-bottom: 1px solid var(--border);
  color: var(--muted);
  font-size: 11px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.03em;
}

.chat-status-close {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  padding: 0;
  border: 0;
  border-radius: 3px;
  background: transparent;
  color: var(--muted);
  cursor: pointer;
}

.chat-status-close:hover {
  background: var(--hover);
  color: var(--fg);
}

.chat-status-list {
  display: flex;
  flex-direction: column;
}

.chat-status-item {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 8px 10px;
}

.chat-status-item + .chat-status-item {
  border-top: 1px solid var(--border);
}

.chat-status-item-main {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 4px 6px;
}

.chat-status-title {
  font-weight: 600;
  color: var(--strong, var(--fg));
}

.status-detail {
  color: var(--muted);
  font-size: 11px;
}

:deep(.status-link) {
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--accent);
  font: inherit;
  cursor: pointer;
  text-decoration: none;
}

:deep(.status-link:hover) {
  text-decoration: underline;
}

:deep(.status-link:focus-visible) {
  outline: 1px solid var(--accent);
  outline-offset: 2px;
  border-radius: 2px;
}

:deep(.status-text svg) {
  display: inline-block;
  vertical-align: -0.125em;
}

.status-icon-spin,
:deep(.status-icon-spin) {
  animation: status-spin 1s linear infinite;
}

@keyframes status-spin {
  to {
    transform: rotate(360deg);
  }
}
</style>
