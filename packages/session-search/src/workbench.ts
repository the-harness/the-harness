// @unocss-include
import { defineSetup, inject, optionalInject } from "@harness/di";
import { UiKeybindingsService } from "@harness/ui-keybindings";
import { UiSettingsService } from "@harness/ui-settings";
import { UiWorkbenchService } from "@harness/ui-workbench";
import SessionSearchPanel from "./panels/SessionSearchPanel.vue";
import SessionSearchSettingsSection from "./panels/SessionSearchSettingsSection.vue";
import { UiSessionSearchService } from "./ui/index.ts";

export const useSessionSearchSettingsSection = defineSetup(() => {
  optionalInject(UiSettingsService)?.use({
    id: "session-search",
    label: "Conversation Search",
    search: "section",
    scope: "harness",
    component: SessionSearchSettingsSection,
  });
});

export const useSessionSearchKeybindings = defineSetup(() => {
  const workbench = inject(UiWorkbenchService);
  optionalInject(UiKeybindingsService)?.use(
    "sessionSearch",
    {
      focusSearch: {
        label: "Search: Find in Conversations",
        key: "Mod+Shift+F",
        run: () => workbench.open("search"),
      },
    },
    { category: "Search" },
  );
});

export const useSessionSearchPanel = defineSetup(() => {
  const workbench = inject(UiWorkbenchService);
  const searchService = inject(UiSessionSearchService);
  workbench.use({
    id: "harness.session-search",
    panels: [
      {
        id: "search",
        title: "Search",
        icon: "i-codicon-search",
        component: SessionSearchPanel,
        location: "left",
        presentation: "view",
        titleActions: searchService.buildTitleActions(),
      },
    ],
  });
});
