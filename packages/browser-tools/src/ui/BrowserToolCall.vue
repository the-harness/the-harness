<script setup lang="ts">
import { BrowserTabDescriptor } from "@harness/browser-proxy/ui";
import type { ToolCallItem } from "@harness/chat-transcript/ui";
import { IconButton } from "@harness/ui-components-base";
import { LinesToolView } from "@harness/ui-components-tools";
import { useService } from "@harness/ui-di";
import { UiNotificationService } from "@harness/ui-notifications";
import { UiTabsService } from "@harness/ui-tabs";
import { computed, ref } from "vue";
import BrowserScreenshot from "./BrowserScreenshot.vue";

const props = defineProps<{ tool: ToolCallItem; sessionId?: string }>();
const tabs = useService(UiTabsService);
const notifications = useService(UiNotificationService);
const preview = ref(false);
const screenshot = computed(() => {
  if (props.tool.name !== "browser_observe") return;
  return props.tool.images?.find((image) => !image.url && (image.data || image.fileId));
});
const tab = computed(() => {
  if (!props.sessionId) return;
  return Array.from(tabs.tabs.values()).find(
    ({ visible, descriptor }) =>
      visible &&
      descriptor instanceof BrowserTabDescriptor &&
      descriptor.sessionId === `chat-${props.sessionId}`,
  );
});

function parse(text?: string): Record<string, unknown> {
  if (text) {
    try {
      const value = JSON.parse(text);
      if (value && typeof value === "object") return value;
    } catch {
      // Arguments can be incomplete while streaming.
    }
  }
  return {};
}

const actions: Record<string, string> = {
  click: "Click",
  hover: "Hover",
  fill: "Fill field",
  type: "Type text",
  press: "Press key",
  pressKey: "Press key",
  select: "Select option",
  scroll: "Scroll",
  drag: "Drag",
  upload: "Attach file",
  uploadFile: "Attach file",
  dialog: "Handle dialog",
  wait: "Wait",
};

const navigateLabels: Record<string, string> = {
  goto: "Open page",
  back: "Go back",
  forward: "Go forward",
  reload: "Reload page",
};

const tabLabels: Record<string, string> = {
  list: "List tabs",
  new: "Open tab",
  select: "Switch tab",
  close: "Close tab",
};

const summary = computed(() => {
  const { name, args, output } = props.tool;
  const input = parse(args);
  const firstLine = output?.split("\n", 1)[0];
  const result = firstLine?.startsWith("{") ? parse(firstLine) : {};
  const url = result.url ?? input.url ?? firstLine?.match(/ \| URL: (\S+)/)?.[1];
  const host = typeof url === "string" && URL.canParse(url) ? new URL(url).host : undefined;
  if (name === "browser_act") {
    const action = String(input.action);
    const target = result.target ?? input.ref ?? input.from;
    return {
      label: Object.hasOwn(actions, action) ? actions[action] : "Interact with page",
      detail: [typeof target === "string" && target, host].filter(Boolean).join(" · "),
      icon: "i-codicon-cursor",
    };
  }
  if (name === "browser_eval")
    return { label: "Run JavaScript", detail: host, icon: "i-codicon-code" };
  if (name === "browser_tabs") {
    const action = String(input.action);
    return {
      label: Object.hasOwn(tabLabels, action) ? tabLabels[action] : "Manage tabs",
      detail: host ?? (typeof input.tabId === "string" ? input.tabId : undefined),
      icon: "i-codicon-browser",
    };
  }
  if (name === "browser_observe") {
    const mode = String(input.mode ?? "ax");
    if (mode === "screenshot") {
      if (props.tool.status === "ok" && !props.tool.images?.length) {
        return { label: "Screenshot unavailable", detail: "Read page text", icon: "i-codicon-eye" };
      }
      return { label: "Take screenshot", detail: host, icon: "i-codicon-device-camera" };
    }
    if (mode === "console") {
      return { label: "Read console", detail: host, icon: "i-codicon-terminal" };
    }
    if (mode === "markdown") {
      return { label: "Read article", detail: host, icon: "i-codicon-book" };
    }
    return { label: "Read page", detail: host, icon: "i-codicon-eye" };
  }
  const navAction = String(input.action ?? "goto");
  return {
    label: Object.hasOwn(navigateLabels, navAction) ? navigateLabels[navAction] : "Open page",
    detail: host,
    icon: "i-codicon-globe",
  };
});

const expanded = computed(() => {
  const text = props.tool.output;
  if (!text?.startsWith("{")) return text;
  const [header = ""] = text.split("\n", 1);
  const result = parse(header);
  return result.tabId ? JSON.stringify(result, null, 2) + text.slice(header.length) : text;
});

async function copyOutput(text?: string): Promise<boolean> {
  if (text === undefined) return false;
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    notifications.error("Clipboard is not available in this browser");
    return false;
  }
}
</script>

<template>
  <LinesToolView v-bind="summary" :content="expanded" :status="tool.status" @copy="copyOutput">
    <template #trailing>
      <IconButton
        v-if="screenshot"
        class="preview-screenshot"
        icon="i-codicon-zoom-in"
        label="Preview screenshot"
        @click.stop="preview = true"
      />
      <IconButton
        v-if="tab"
        class="reveal-browser"
        icon="i-codicon-open-preview"
        label="Show browser tab"
        @click.stop="tabs.reveal(tab.tabId)"
      />
    </template>
  </LinesToolView>
  <BrowserScreenshot
    v-if="preview && screenshot"
    :image="screenshot"
    :host="summary.detail"
    @close="preview = false"
  />
</template>

<style scoped>
.preview-screenshot,
.reveal-browser {
  width: 18px;
  height: 18px;
  padding: 2px;
  font-size: 13px;
}
@media (hover: hover) {
  .tl-head:not(:hover, :focus-within) .reveal-browser {
    opacity: 0;
  }
}
</style>
