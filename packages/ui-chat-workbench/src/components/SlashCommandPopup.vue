<script setup lang="ts">
import {
  getDraftText,
  UiComposerService,
  withDraftText,
} from "@harness/chat-composer/ui";
import type { SessionId } from "@harness/session-manager/types";
import {
  SlashCommandMenu,
  UiSlashCommandsService,
  type UiSlashCommand,
} from "@harness/slash-commands/ui";
import { useScope, useService } from "@harness/ui-di";
import { UiNotificationService } from "@harness/ui-notifications";
import Fuse from "fuse.js";
import { computed, nextTick, onBeforeUnmount, ref, useId, watch } from "vue";

const props = defineProps<{
  readonly sessionId?: SessionId;
}>();

const diScope = useScope();
const notifications = useService(UiNotificationService);
const composerService = useService(UiComposerService);
const composer = computed(() => composerService);
const slashCommands = computed(() => diScope.getOptional(UiSlashCommandsService));

const menuId = useId();
const menuEl = ref<HTMLElement>();
const dismissed = ref(false);
const focused = ref(false);
const activeIndex = ref(0);
let draftRevision = 0;

function filterSlashCommands(
  commands: readonly UiSlashCommand[],
  query: string,
): readonly UiSlashCommand[] {
  const q = query.trim();
  if (!q) return commands;
  const fuse = new Fuse(commands, {
    keys: [
      { name: "name", weight: 2 },
      { name: "description", weight: 1 },
    ],
    threshold: 0.4,
  });
  return fuse.search(q).map((hit) => hit.item);
}

const draftText = computed(() =>
  composer.value ? getDraftText(composer.value.draft.value) : "",
);

const slashQuery = computed(() => {
  if (!composer.value || composer.value.isEditingQueue.value) return null;
  const match = draftText.value.trimStart().match(/^\/(\S*)$/);
  return match ? match[1]! : null;
});

const items = computed<readonly UiSlashCommand[]>(() => {
  const query = slashQuery.value;
  if (query === null || dismissed.value || !focused.value) return [];
  return filterSlashCommands(slashCommands.value?.commands.value ?? [], query);
});

watch(draftText, () => {
  draftRevision++;
  dismissed.value = false;
  activeIndex.value = 0;
}, { flush: "sync" });

watch(items, (list) => {
  activeIndex.value = Math.min(activeIndex.value, Math.max(0, list.length - 1));
  if (!composer.value) return;
  if (list.length > 0) {
    composer.value.activePopup.value = {
      id: menuId,
      activeDescendant: `${menuId}-${activeIndex.value}`,
    };
  } else if (composer.value.activePopup.value?.id === menuId) {
    composer.value.activePopup.value = undefined;
  }
}, { flush: "sync" });

watch(activeIndex, (index) => {
  if (!composer.value || composer.value.activePopup.value?.id !== menuId) return;
  composer.value.activePopup.value = {
    id: menuId,
    activeDescendant: `${menuId}-${index}`,
  };
}, { flush: "sync" });

function setDraftText(text: string) {
  if (!composer.value) return;
  composer.value.draft.value = withDraftText(composer.value.draft.value, text);
}

function applyCommand(cmd: UiSlashCommand, submitImmediately: boolean) {
  if (submitImmediately && !cmd.requiresArgs) {
    void runCommand(cmd);
    return;
  }
  setDraftText(`/${cmd.name} `);
  dismissed.value = true;
  composer.value?.requestFocus({ atEnd: true });
}

async function runCommand(command: UiSlashCommand, args?: string) {
  if (!composer.value) return;
  const originalText = draftText.value;
  const sessionId = props.sessionId;
  const restoreFocus = Boolean(
    document.activeElement instanceof Node && menuEl.value?.contains(document.activeElement),
  );
  const revision = draftRevision;
  setDraftText("");
  dismissed.value = true;
  try {
    await command.execute(args);
  } catch (error) {
    if (props.sessionId === sessionId && draftRevision === revision + 1 && draftText.value === "") {
      setDraftText(originalText);
    }
    notifications.error(error instanceof Error ? error.message : `Could not run /${command.name}.`);
  } finally {
    if (restoreFocus) {
      void nextTick(() => {
        if (props.sessionId === sessionId && document.activeElement === document.body) {
          composer.value?.requestFocus();
        }
      });
    }
  }
}

function dismiss() {
  composer.value?.requestFocus();
  dismissed.value = true;
}

function onBlur(event: FocusEvent) {
  if (event.relatedTarget instanceof Node && menuEl.value?.contains(event.relatedTarget)) return;
  focused.value = false;
  dismissed.value = true;
}

composerService.hooks.keydown.use((event, next) => {
  const list = items.value;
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
    const submit = event.key === "Enter";
    if (submit && event.repeat) return;
    const item = list[activeIndex.value];
    if (item) applyCommand(item, submit);
    return;
  }
  next();
});

watch(
  () => composerService.isFocused.value,
  (isFocused) => {
    if (isFocused) {
      focused.value = true;
      dismissed.value = false;
    } else if (!menuEl.value?.contains(document.activeElement)) {
      focused.value = false;
      dismissed.value = true;
    }
  },
  { immediate: true },
);

onBeforeUnmount(() => {
  if (composer.value?.activePopup.value?.id === menuId) {
    composer.value.activePopup.value = undefined;
  }
});
</script>

<template>
  <div v-if="items.length > 0" ref="menuEl" class="slash-popup-host" @focusout="onBlur">
    <SlashCommandMenu
      :id="menuId"
      :items="items"
      :active-index="activeIndex"
      @select="applyCommand($event, true)"
      @hover="activeIndex = $event"
      @dismiss="dismiss"
    />
  </div>
  <slot />
</template>

<style scoped>
.slash-popup-host {
  display: contents;
}
</style>
