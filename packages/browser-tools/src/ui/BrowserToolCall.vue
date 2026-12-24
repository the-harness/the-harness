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
  fill: "Fill field",
  hover: "Hover",
  pressKey: "Press key",
  scroll: "Scroll",
  select: "Select option",
  uploadFile: "Attach file",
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
    const target = result.target ?? input.ref;
    return {
      label: Object.hasOwn(actions, action) ? actions[action] : "Interact with page",
      detail: [typeof target === "string" && target, host].filter(Boolean).join(" · "),
      icon: "i-codicon-cursor",
    };
  }
  if (name === "browser_eval")
    return { label: "Run JavaScript", detail: host, icon: "i-codicon-code" };
  if (name === "browser_observe") {
    const capture = input.mode === "screenshot";
    if (capture && props.tool.status === "ok" && !props.tool.images?.length) {
      return { label: "Screenshot unavailable", detail: "Read page text", icon: "i-codicon-eye" };
    }
    return {
      label: capture ? "Take screenshot" : "Read page",
      detail: host,
      icon: capture ? "i-codicon-device-camera" : "i-codicon-eye",
    };
  }
  return { label: "Open page", detail: host, icon: "i-codicon-globe" };
});

const expanded = computed(() => {
  const text = props.tool.output;
  if (!text?.startsWith("{")) return text;
  const [header = ""] = text.split("\n", 1);
  const result = parse(header);
  return result.tabId ? JSON.stringify(result, null, 2) + text.slice(header.length) : text;
});

async function copyOutput(text?: string) {
  if (!text) return;
  try {
    await navigator.clipboard.writeText(text);
    notifications.success("Copied to clipboard");
  } catch {
    notifications.error("Clipboard is not available in this browser");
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
