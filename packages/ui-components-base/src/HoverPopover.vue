<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";

const props = withDefaults(
  defineProps<{
    open: boolean;
    anchor: HTMLElement | null;
    pinned?: boolean;
    interactive?: boolean;
    gap?: number;
    closeDelay?: number;
    switchDelay?: number;
    zIndex?: number;
  }>(),
  {
    pinned: false,
    interactive: true,
    gap: 6,
    closeDelay: 200,
    switchDelay: 180,
    zIndex: 1600,
  },
);

const emit = defineEmits<{
  close: [];
}>();

const popoverEl = ref<HTMLElement>();
const popoverStyle = ref<Record<string, string>>({
  left: "0px",
  top: "0px",
  zIndex: String(props.zIndex),
  "--hover-popover-bridge": `${props.gap + 2}px`,
});

let hideTimer: ReturnType<typeof setTimeout> | undefined;
let switchTimer: ReturnType<typeof setTimeout> | undefined;
let leavePoint: { x: number; y: number } | undefined;

function clearHideTimer() {
  if (hideTimer !== undefined) {
    clearTimeout(hideTimer);
    hideTimer = undefined;
  }
}

function clearSwitchTimer() {
  if (switchTimer !== undefined) {
    clearTimeout(switchTimer);
    switchTimer = undefined;
  }
}

function clearTimers() {
  clearHideTimer();
  clearSwitchTimer();
}

function closeNow() {
  clearTimers();
  leavePoint = undefined;
  emit("close");
}

function scheduleClose() {
  if (props.pinned) return;
  clearHideTimer();
  hideTimer = setTimeout(() => {
    if (!props.pinned) closeNow();
  }, props.closeDelay);
}

function sign(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  return (px - bx) * (ay - by) - (ax - bx) * (py - by);
}

function isPointInTriangle(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
): boolean {
  const d1 = sign(px, py, ax, ay, bx, by);
  const d2 = sign(px, py, bx, by, cx, cy);
  const d3 = sign(px, py, cx, cy, ax, ay);
  const hasNeg = d1 < 0 || d2 < 0 || d3 < 0;
  const hasPos = d1 > 0 || d2 > 0 || d3 > 0;
  return !(hasNeg && hasPos);
}

function isMovingTowardPopover(clientX: number, clientY: number): boolean {
  const pop = popoverEl.value;
  if (!pop || !leavePoint || !props.interactive) return false;
  const rect = pop.getBoundingClientRect();
  if (leavePoint.y < rect.bottom - 2) return false;
  return isPointInTriangle(
    clientX,
    clientY,
    leavePoint.x,
    leavePoint.y + 2,
    rect.left - 6,
    rect.bottom,
    rect.right + 6,
    rect.bottom,
  );
}

async function updatePosition() {
  if (!props.open || !props.anchor) return;
  await nextTick();
  const pop = popoverEl.value;
  const anchor = props.anchor;
  if (!pop || !anchor || !anchor.isConnected) return;
  const rect = anchor.getBoundingClientRect();
  const popW = pop.offsetWidth;
  const popH = pop.offsetHeight;
  const left = Math.min(
    Math.max(8, rect.left + rect.width / 2 - popW / 2),
    window.innerWidth - popW - 8,
  );
  const top = Math.max(8, rect.top - popH - props.gap);
  popoverStyle.value = {
    left: `${left}px`,
    top: `${top}px`,
    zIndex: String(props.zIndex),
    "--hover-popover-bridge": `${props.gap + 2}px`,
  };
}

watch(
  [() => props.open, () => props.anchor],
  ([open, anchor]) => {
    if (open && anchor) {
      clearTimers();
      leavePoint = undefined;
      void updatePosition();
    } else if (!open) {
      clearTimers();
      leavePoint = undefined;
    }
  },
  { flush: "post" },
);

function onAnchorEnter(event: MouseEvent, apply: () => void) {
  if (props.pinned) return;
  if (props.open && isMovingTowardPopover(event.clientX, event.clientY)) {
    clearSwitchTimer();
    switchTimer = setTimeout(() => {
      switchTimer = undefined;
      if (!props.pinned) apply();
    }, props.switchDelay);
    return;
  }
  clearTimers();
  leavePoint = undefined;
  apply();
}

function onAnchorLeave(event: MouseEvent) {
  clearSwitchTimer();
  leavePoint = { x: event.clientX, y: event.clientY };
  scheduleClose();
}

function onPopoverEnter() {
  clearTimers();
  leavePoint = undefined;
}

function onDocumentClick(event: MouseEvent) {
  if (!props.open) return;
  const target = event.target as Node | null;
  if (target && popoverEl.value?.contains(target)) return;
  if (target && props.anchor?.contains(target)) return;
  closeNow();
}

function onDocumentKeydown(event: KeyboardEvent) {
  if (event.key === "Escape" && props.open) {
    closeNow();
  }
}

onMounted(() => {
  document.addEventListener("click", onDocumentClick);
  document.addEventListener("keydown", onDocumentKeydown);
});

onBeforeUnmount(() => {
  clearTimers();
  document.removeEventListener("click", onDocumentClick);
  document.removeEventListener("keydown", onDocumentKeydown);
});

defineExpose({
  onAnchorEnter,
  onAnchorLeave,
  cancelPending: clearTimers,
});
</script>

<template>
  <Teleport to="body">
    <div
      v-if="open"
      ref="popoverEl"
      class="hover-popover"
      :class="{ interactive }"
      :style="popoverStyle"
      @mouseenter="onPopoverEnter"
      @mouseleave="scheduleClose"
    >
      <slot />
    </div>
  </Teleport>
</template>

<style>
.hover-popover {
  position: fixed;
  border-radius: 3px;
  border: 1px solid var(--border);
  background: var(--raised);
  box-shadow: 0 4px 14px var(--shadow);
  font-size: 12px;
  line-height: 18px;
  color: var(--fg);
  user-select: text;
  -webkit-user-select: text;
}

.hover-popover.interactive::after {
  content: "";
  position: absolute;
  left: 0;
  right: 0;
  top: 100%;
  height: var(--hover-popover-bridge, 8px);
}
</style>
