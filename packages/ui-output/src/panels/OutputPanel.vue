<!-- UI reference skill: vscode-ui; revision: 4378eb0b965339a354d357fcb5ae33d2e10bf20e; components: SelectBox, ActionBar. Adaptation: Native grouped channel picker and a clear action in the Output toolbar. -->
<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";
import { useService } from "@harness/ui-di";
import { ContextMenu } from "@harness/ui-menu";
import { UiOutputService, type OutputChannel, type OutputChannelGroup, type OutputMenuContext } from "@harness/ui-output";

const output = useService(UiOutputService);
const activeId = output.activeChannelId;
const log = ref<HTMLElement>();
const channelPicker = ref<HTMLSelectElement>();
const clearButton = ref<HTMLButtonElement>();
const contextMenu = ref<InstanceType<typeof ContextMenu>>();
const context = shallowRef<OutputMenuContext>();
const menuGroups = computed(() => {
  const target = context.value;
  if (!target || !output.channels.value.some((channel) => channel.id === target.channelId)) return [];
  return output.menu.resolve(target);
});

async function openMenu(event: MouseEvent | KeyboardEvent) {
  if (event instanceof KeyboardEvent &&
    (event.isComposing || (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")))) return;
  const element = log.value;
  const channelId = activeId.value;
  if (!element || !channelId) return;
  const selection = window.getSelection();
  context.value = {
    channelId,
    selection: selection?.anchorNode && selection.focusNode && element.contains(selection.anchorNode) && element.contains(selection.focusNode) ? selection.toString() : "",
    selectAll,
  };
  if (!menuGroups.value.length) return;
  event.preventDefault();
  event.stopPropagation();
  await nextTick();
  contextMenu.value?.show(event instanceof MouseEvent ? event : element, element);
}

function selectAll() {
  const element = log.value;
  if (!element?.isConnected) return;
  const range = document.createRange();
  range.selectNodeContents(element);
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
  element.focus();
}

function onKeydown(event: KeyboardEvent) {
  if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
  if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "a") {
    event.preventDefault();
    event.stopPropagation();
    selectAll();
  } else {
    void openMenu(event);
  }
}

const activeChannel = computed(() =>
  output.channels.value.find((channel) => channel.id === activeId.value),
);
const viewports = new WeakMap<OutputChannel, { top: number; left: number; follow: boolean }>();
function saveViewport(channel = activeChannel.value) {
  const element = log.value;
  if (!channel || !element?.clientHeight) return;
  viewports.set(channel, {
    top: element.scrollTop,
    left: element.scrollLeft,
    follow: element.scrollHeight - element.clientHeight - element.scrollTop <= 2,
  });
}
function restoreViewport() {
  const element = log.value;
  const channel = activeChannel.value;
  if (!element?.clientHeight) return;
  const viewport = channel && viewports.get(channel);
  element.scrollTop = viewport && !viewport.follow ? viewport.top : element.scrollHeight;
  element.scrollLeft = viewport?.left ?? 0;
}
let resizeObserver: ResizeObserver | undefined;
onMounted(() => {
  const element = log.value;
  if (!element) return;
  let height = element.clientHeight;
  resizeObserver = new ResizeObserver(() => {
    const nextHeight = element.clientHeight;
    if (!nextHeight) {
      height = 0;
      return;
    }
    if (!height) restoreViewport();
    else if (nextHeight < height && element.scrollHeight - height - element.scrollTop <= 2) {
      element.scrollTop = element.scrollHeight;
    }
    height = nextHeight;
  });
  resizeObserver.observe(element);
});
onBeforeUnmount(() => resizeObserver?.disconnect());
watch(
  () => [activeChannel.value, activeChannel.value?.lines.join("\n")] as const,
  async ([channel, text], previous) => {
    const element = log.value;
    const previousChannel = previous?.[0];
    const clearWasFocused = channel !== previousChannel && document.activeElement === clearButton.value;
    const selection = window.getSelection();
    const anchor = selection?.anchorNode;
    const focus = selection?.focusNode;
    const selected = element && channel === previousChannel && text?.startsWith(previous?.[1] ?? "") &&
      anchor instanceof Text && focus instanceof Text &&
      anchor.parentElement?.parentElement === element && focus.parentElement?.parentElement === element
      ? { anchor: anchor.parentElement, focus: focus.parentElement, anchorOffset: selection!.anchorOffset, focusOffset: selection!.focusOffset }
      : undefined;
    if (element && previousChannel && previousChannel !== channel) {
      contextMenu.value?.close();
      context.value = undefined;
      if (selection?.anchorNode && selection.focusNode &&
        element.contains(selection.anchorNode) && element.contains(selection.focusNode)) {
        selection.removeAllRanges();
      }
    }
    saveViewport(previousChannel);
    await nextTick();
    if (!log.value || activeChannel.value !== channel) return;
    if (clearWasFocused && document.activeElement === document.body) channelPicker.value?.focus();
    if (selected?.anchor.isConnected && selected.focus.isConnected &&
      selected.anchor.firstChild instanceof Text && selected.focus.firstChild instanceof Text) {
      selection?.setBaseAndExtent(selected.anchor.firstChild, selected.anchorOffset, selected.focus.firstChild, selected.focusOffset);
    }
    restoreViewport();
  },
  { immediate: true, flush: "pre" },
);

const clearAction = computed(() => {
  const channel = activeChannel.value;
  if (!channel) return;
  return {
    key: Symbol(),
    run() {
      if (activeChannel.value !== channel) return;
      const control = document.activeElement;
      channel.clear();
      void nextTick(() => {
        if (activeChannel.value === channel &&
          (document.activeElement === control || document.activeElement === document.body)) log.value?.focus();
      });
    },
  };
});
const channelGroups = computed(() => {
  const groups = new Map<
    string | undefined,
    {
      workspace?: OutputChannelGroup;
      channels: OutputChannel[];
    }
  >();
  for (const channel of output.channels.value) {
    const workspace = channel.group;
    const group = groups.get(workspace?.id);
    if (group) group.channels.push(channel);
    else groups.set(workspace?.id, { workspace, channels: [channel] });
  }
  return [...groups.values()];
});

function groupLabel(workspace: OutputChannelGroup | undefined): string {
  if (!workspace) return "Other";
  return workspace.detail ? `${workspace.label} — ${workspace.detail}` : workspace.label;
}
</script>

<template>
  <section class="panel-fill output-panel">
    <div class="output-toolbar">
      <span
        v-if="activeChannel?.group"
        class="output-workspace"
        :title="groupLabel(activeChannel.group)"
      >
        {{ activeChannel.group.label }}
      </span>
      <select ref="channelPicker" v-model="activeId" :disabled="!channelGroups.length" aria-label="Output Channel">
        <option v-if="!channelGroups.length" :value="null">No output channels</option>
        <optgroup
          v-for="{ workspace, channels } in channelGroups"
          :key="workspace?.id"
          :label="groupLabel(workspace)"
        >
          <option v-for="channel in channels" :key="channel.id" :value="channel.id">
            {{ channel.name }}
          </option>
        </optgroup>
      </select>
      <button
        ref="clearButton"
        :key="clearAction?.key"
        type="button"
        class="output-clear"
        title="Clear Output"
        aria-label="Clear Output"
        :disabled="!clearAction || !activeChannel?.lines.length"
        :onClick="clearAction?.run"
      >
        <span class="i-codicon-clear-all" aria-hidden="true" />
      </button>
    </div>
    <div class="output-content">
      <pre ref="log" class="output-log" tabindex="0" aria-label="Output content"
        @contextmenu="openMenu" @keydown="onKeydown" @scroll="saveViewport()"><template v-for="(line, index) in activeChannel?.lines" :key="index"><span>{{ line }}</span>{{ index < activeChannel!.lines.length - 1 ? "\n" : "" }}</template></pre>
      <div v-if="!activeChannel?.lines.length" class="output-empty" role="status">
        <span class="i-codicon-output h-6 w-6" aria-hidden="true" />
        <span>{{ activeChannel ? 'No output yet' : 'No output channels' }}</span>
        <span class="text-[11px]">{{ activeChannel ? 'Output from this channel will appear here.' : 'Output will appear when a channel is created.' }}</span>
      </div>
    </div>
    <ContextMenu ref="contextMenu" label="Output actions" :groups="menuGroups" />
  </section>
</template>

<style scoped>
.output-panel {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
}

.output-toolbar {
  display: flex;
  flex: none;
  align-items: center;
  gap: 6px;
  min-height: 28px;
  padding: 2px 8px;
  border-bottom: 1px solid var(--border);
}

.output-workspace {
  min-width: 0;
  max-width: 45%;
  overflow: hidden;
  color: var(--muted);
  font-size: 11px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.output-toolbar select {
  min-width: 0;
  flex: 1;
  max-width: 320px;
  min-height: 22px;
  padding: 1px 6px;
  border: 1px solid var(--control-border);
  border-radius: 2px;
  background: var(--input);
  color: var(--fg);
  font-size: 12px;
}

.output-clear {
  display: grid;
  flex: none;
  width: 22px;
  height: 22px;
  place-items: center;
  border-radius: 4px;
  color: var(--strong);
}

.output-clear:not(:disabled):hover {
  background: var(--hover);
}

.output-toolbar :is(select, button):focus-visible {
  outline: 1px solid var(--selection-border);
}

.output-toolbar :disabled {
  opacity: 0.6;
}

.output-clear span {
  width: 16px;
  height: 16px;
}

.output-log:focus-visible {
  outline: 1px solid var(--selection-border);
  outline-offset: -1px;
}

.output-content {
  position: relative;
  display: flex;
  flex: 1;
  min-height: 0;
  min-width: 0;
}

.output-empty {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 12px;
  color: var(--muted);
  font-size: 12px;
  text-align: center;
  pointer-events: none;
}

.output-log {
  flex: 1;
  min-height: 0;
  min-width: 0;
  margin: 0;
  padding: 8px 12px;
  overflow: auto;
  font-size: 12px;
  line-height: 1.5;
  user-select: text;
  -webkit-user-select: text;
}
</style>
