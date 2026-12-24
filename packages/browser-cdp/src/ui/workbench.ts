import { brand } from "@harness/brand";
import type { BrowserSessionId } from "@harness/browser";
import { useSessionBrowserTabPersistence } from "@harness/browser/workbench";
import { defineSetup, inject } from "@harness/di";
import { UiCommandsService } from "@harness/ui-commands";
import { TabWithSeedSync } from "@harness/ui-storage";
import { UiTabsService, type OpenTabOptions, type TabInstance } from "@harness/ui-tabs";
import { watch } from "reactivity";
import { CdpBrowserTabDescriptor, formatCdpTabTitle } from "./BrowserTab.ts";
import CdpBrowserTab from "./CdpBrowserTab.vue";
import { UiCdpBrowserService } from "./index.ts";

export function openCdpBrowserTab(
  tabs: UiTabsService,
  options: {
    readonly sessionId: string;
    readonly initialUrl?: string;
  },
  tabOptions?: OpenTabOptions,
): TabInstance<CdpBrowserTabDescriptor> {
  const existingGroup = [...tabs.tabs.values()]
    .filter(({ descriptor }) => descriptor instanceof CdpBrowserTabDescriptor)
    .map(({ tabId }) => tabs.groupForPanel(tabId))
    .find((id) => id !== undefined);

  const openOptions: OpenTabOptions = tabOptions ?? {
    ...(existingGroup
      ? { groupId: existingGroup }
      : {
          split: {
            direction: "right",
            belowWhenNarrowerThan: 640,
          },
        }),
    keepMounted: true,
  };

  return tabs.open(
    CdpBrowserTabDescriptor.create({
      sessionId: brand<BrowserSessionId>(options.sessionId),
      initialUrl: options.initialUrl,
    }),
    openOptions,
  );
}

export const useCdpBrowserSessionTabs = defineSetup(() => {
  useSessionBrowserTabPersistence({
    type: CdpBrowserTabDescriptor,
    storageKey: "harness:browser:tabs",
    sync: new TabWithSeedSync(),
  });
});

export const useBrowserCdpWorkbench = defineSetup(() => {
  const tabs = inject(UiTabsService);
  const commands = inject(UiCommandsService);
  const uiCdp = inject(UiCdpBrowserService);

  tabs.useRenderer({
    descriptor: CdpBrowserTabDescriptor,
    component: CdpBrowserTab,
    icon: "i-codicon-globe",
  });

  commands.useCommand(
    "browser.cdp.open",
    async (initialUrl?: string) => {
      const created = await uiCdp.openTab(initialUrl);
      return openCdpBrowserTab(tabs, { sessionId: created.id, initialUrl: created.url });
    },
    {
      title: "Browser (CDP): Open Backend Browser",
      icon: "i-codicon-globe",
    },
  );

  // Sync backend-created CDP tabs (e.g. opened by an agent) into workbench tabs and update titles.
  watch(
    () => uiCdp.tabs.value,
    (list) => {
      for (const item of list) {
        const existing = [...tabs.tabs.values()].find(
          (t) =>
            t.descriptor instanceof CdpBrowserTabDescriptor && t.descriptor.sessionId === item.id,
        );
        if (!existing) {
          openCdpBrowserTab(tabs, { sessionId: item.id, initialUrl: item.url });
        } else {
          existing.title = formatCdpTabTitle(item.title, item.url);
        }
      }
    },
    { immediate: true },
  );
});
