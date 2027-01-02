import { BrowserBackendField, BrowserProxyModeField } from "@harness/browser/config";
import { ChatToolCallSlot, toToolCallItem } from "@harness/chat-transcript/ui";
import { UiConfigService } from "@harness/config/ui";
import { defineSetup, inject } from "@harness/di";
import { h, type FunctionalComponent } from "vue";
import BrowserToolCall from "./BrowserToolCall.vue";

const names = new Set([
  "browser_navigate",
  "browser_observe",
  "browser_act",
  "browser_eval",
  "browser_tabs",
]);

export const useBrowserToolsWorkbench = defineSetup(() => {
  const config = inject(UiConfigService);
  const backend = config.use(BrowserBackendField);
  const mode = config.use(BrowserProxyModeField);
  const render: FunctionalComponent<Parameters<typeof ChatToolCallSlot>[0]> = (
    { call, result, status, sessionId },
    { slots },
  ) =>
    names.has(call.name) && backend.value === "proxy" && mode.value === "in-app"
      ? h(BrowserToolCall, { tool: toToolCallItem(call, result, { status }), sessionId })
      : slots.default?.();
  ChatToolCallSlot.use(render);
});
