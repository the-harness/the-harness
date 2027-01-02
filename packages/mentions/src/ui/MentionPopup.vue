<script setup lang="ts">
import {
  getInlineLogicalText,
  isInlineBlock,
  spliceInlineBlocks,
  UiComposerService,
} from "@harness/chat-composer/ui";
import { TextBlock } from "@harness/llm";
import type { SessionId } from "@harness/session-manager/types";
import { useScope, useService } from "@harness/ui-di";
import { computed, onBeforeUnmount, ref, shallowRef, useId, watch } from "vue";
import { UiMentionService, type MentionMenuEntry } from "./index.ts";
import MentionMenu from "./MentionMenu.vue";

function parseMentionTrigger(text: string, cursor: number) {
  const before = text.slice(0, cursor);
  const atIndex = before.lastIndexOf("@");
  if (atIndex === -1) return null;
  if (atIndex > 0 && !/[\s\uFFFC([{"'`]/.test(before[atIndex - 1]!)) return null;
  const query = before.slice(atIndex + 1);
  if (/[\s\uFFFC]/.test(query)) return null;
  return { start: atIndex, end: cursor, query };
}

const props = defineProps<{
  readonly sessionId?: SessionId;
}>();

const diScope = useScope();
const composer = useService(UiComposerService);
const mentions = computed(() => diScope.getOptional(UiMentionService));

const menuId = useId();
const menuEl = ref<HTMLElement>();
const dismissed = ref(false);
const activeIndex = ref(0);
const items = shallowRef<readonly MentionMenuEntry[]>([]);
let activeSearch: AbortController | undefined;

const inlineBlocks = computed(() =>
  composer.draft.value.filter((block) => isInlineBlock(block)),
);

const trigger = computed(() => {
  if (!composer.isFocused.value || composer.isEditingQueue.value) return null;
  const sel = composer.selection.value;
  if (!sel || sel.start !== sel.end) return null;
  const text = getInlineLogicalText(inlineBlocks.value);
  return parseMentionTrigger(text, sel.start);
});

watch(
  [trigger, mentions],
  ([match, service]) => {
    activeSearch?.abort();
    activeSearch = undefined;
    if (!match || !service) {
      items.value = [];
      return;
    }
    dismissed.value = false;
    activeIndex.value = 0;
    const controller = new AbortController();
    activeSearch = controller;
    void (async () => {
      for await (const nextItems of service.search(
        match.query,
        props.sessionId,
        controller.signal,
      )) {
        if (controller.signal.aborted) return;
        items.value = nextItems;
        activeIndex.value = Math.min(activeIndex.value, Math.max(0, nextItems.length - 1));
      }
    })();
  },
  { immediate: true },
);

const visibleItems = computed(() => (dismissed.value || !trigger.value ? [] : items.value));

watch(
  [visibleItems, activeIndex],
  ([list, index]) => {
    if (list.length > 0) {
      composer.activePopup.value = {
        id: menuId,
        activeDescendant: `${menuId}-${index}`,
      };
    } else if (composer.activePopup.value?.id === menuId) {
      composer.activePopup.value = undefined;
    }
  },
  { flush: "sync" },
);

function selectItem(item: MentionMenuEntry) {
  const match = trigger.value;
  if (!match) return;
  const attachments = composer.draft.value.filter((block) => !(block instanceof TextBlock));
  const block = item.createBlock();
  const nextInline = spliceInlineBlocks(inlineBlocks.value, match.start, match.end, [block]);
  composer.draft.value = [...nextInline, ...attachments];
  const nextCaret = match.start + 1;
  composer.selection.value = { start: nextCaret, end: nextCaret };
  dismissed.value = true;
  composer.requestFocus();
}

composer.hooks.keydown.use((event, next) => {
  const list = visibleItems.value;
  if (!list.length || event.shiftKey || event.altKey || event.metaKey || event.ctrlKey) {
    next();
    return;
  }
  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    event.preventDefault();
    const step = event.key === "ArrowDown" ? 1 : -1;
    activeIndex.value = (activeIndex.value + step + list.length) % list.length;
    return;
  }
  if (event.key === "Escape") {
    event.preventDefault();
    dismissed.value = true;
    return;
  }
  if (event.key === "Tab" || event.key === "Enter") {
    event.preventDefault();
    if (event.key === "Enter" && event.repeat) return;
    const item = list[activeIndex.value];
    if (item) selectItem(item);
    return;
  }
  next();
});

onBeforeUnmount(() => {
  activeSearch?.abort();
  if (composer.activePopup.value?.id === menuId) {
    composer.activePopup.value = undefined;
  }
});
</script>

<template>
  <div v-if="visibleItems.length > 0" ref="menuEl" class="mention-popup-host">
    <MentionMenu
      :id="menuId"
      :items="visibleItems"
      :active-index="activeIndex"
      @select="selectItem"
      @hover="activeIndex = $event"
      @dismiss="dismissed = true; composer.requestFocus()"
    />
  </div>
  <slot />
</template>

<style scoped>
.mention-popup-host {
  display: contents;
}
</style>
