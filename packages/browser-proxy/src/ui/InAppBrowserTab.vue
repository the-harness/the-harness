<script setup lang="ts">
import { useService } from "@harness/ui-di";
import { TabSync, UiStorageService } from "@harness/ui-storage";
import { TabContext, UiTabsService } from "@harness/ui-tabs";
import { onMounted, watch } from "vue";
import { z } from "zod";
import { type BrowserTabDescriptor, formatBrowserTabTitle, openBrowserTab } from "./BrowserTab.ts";
import InAppBrowser from "./InAppBrowser.vue";
import { UiBrowserService, useBrowserSession, type BrowserSessionController } from "./session.ts";

const tabs = useService(UiTabsService);
const browser = useService(UiBrowserService);
const tab = useService(TabContext).tab;
const descriptor = tab.descriptor as BrowserTabDescriptor;
const storage = useService(UiStorageService).scope("browser", descriptor.sessionId);
const locationKey = "harness:browser:location";
const lastPage = storage.use(
  locationKey,
  { url: z.string().default(""), selected: z.boolean().default(false) },
  new TabSync(),
);
const initialUrl = lastPage.url || descriptor.initialUrl;

const session =
  browser.sessions.value.find(
    (s): s is BrowserSessionController => s.id === descriptor.sessionId && "attachIframe" in s,
  ) ??
  tab.scope.run(() =>
    useBrowserSession({
      id: descriptor.sessionId,
      onOpenUrl: (initialUrl) => openBrowserTab(tabs, { initialUrl }),
    }),
  );

onMounted(() => {
  if (lastPage.selected) tabs.reveal(tab.tabId, { preserveFocus: true });
});
watch(
  () => tabs.groups.value.find((group) => group.tabIds.includes(tab.tabId))?.activeTabId,
  (activeTabId) => {
    if (activeTabId && tab.visible) lastPage.selected = activeTabId === tab.tabId;
  },
);

tabs.runOnce(tab, "browser-location", () => {
  watch(
    () => [session.title.value, session.url.value] as const,
    ([title, url]) => {
      tab.title = formatBrowserTabTitle(title, url || initialUrl);
      if (!url) return;
      const page = URL.parse(url);
      lastPage.url =
        page && /^https?:$/.test(page.protocol) && !page.username && !page.password
          ? page.href
          : "";
    },
    { immediate: true },
  );
  tab.scope.onDispose(() => storage.delete(locationKey));
});
</script>

<template>
  <InAppBrowser
    :session="session"
    :session-id="descriptor.sessionId"
    :initial-url="initialUrl"
    :hosted-iframe="true"
  />
</template>
