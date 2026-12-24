<script setup lang="ts">
import { useOptionalService, useService } from "@harness/ui-di";
import { TabContext } from "@harness/ui-tabs";
import { watch } from "vue";
import { CdpBrowserTabDescriptor, formatCdpTabTitle } from "./BrowserTab.ts";
import CdpBrowserView from "./CdpBrowserView.vue";
import { UiCdpBrowserService } from "./index.ts";

const tab = useService(TabContext).tab;
const descriptor = tab.descriptor as CdpBrowserTabDescriptor;
const uiCdp = useOptionalService(UiCdpBrowserService);

watch(
  () => {
    const state = uiCdp?.tabs.value.find((t) => t.id === descriptor.sessionId);
    return [state?.title ?? "", state?.url ?? ""] as const;
  },
  ([title, url]) => {
    tab.title = formatCdpTabTitle(title, url || descriptor.initialUrl);
  },
  { immediate: true },
);
</script>

<template>
  <CdpBrowserView :session-id="descriptor.sessionId" :initial-url="descriptor.initialUrl" />
</template>
