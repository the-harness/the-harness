// @unocss-include
import { defineSetup, inject, optionalInject } from "@harness/di";
import { UiKeybindingsService } from "@harness/ui-keybindings";
import { UiSettingsService } from "@harness/ui-settings";
import { UiPrimarySidebarService } from "@harness/ui-primary-sidebar";
import SessionSearchPanel from "./panels/SessionSearchPanel.vue";
import SessionSearchSettingsSection from "./panels/SessionSearchSettingsSection.vue";
import { UiSessionSearchService } from "./ui/index.ts";

export const useSessionSearchSettingsSection = defineSetup(() => {
  optionalInject(UiSettingsService)?.use({
    id: "session-search",
    label: "Search",
    search: "section",
    scope: "harness",
    component: SessionSearchSettingsSection,
  });
});

export const useSessionSearchKeybindings = defineSetup(() => {
  const primarySidebar = inject(UiPrimarySidebarService);
  const searchService = optionalInject(UiSessionSearchService);
  optionalInject(UiKeybindingsService)?.use(
    "sessionSearch",
    {
      focusSearch: {
        label: "Search: Find in Conversations",
        key: "Mod+Shift+F",
        run: () => {
          primarySidebar.open("search");
          searchService?.requestFocus();
        },
      },
    },
    { category: "Search" },
  );
});

export const useSessionSearchPanel = defineSetup(() => {
  const primarySidebar = inject(UiPrimarySidebarService);
  const searchService = inject(UiSessionSearchService);
  primarySidebar.usePanel({
    id: "search",
    title: "Search",
    icon: "i-codicon-search",
    component: SessionSearchPanel,
    titleActions: searchService.buildTitleActions(),
  });
});
