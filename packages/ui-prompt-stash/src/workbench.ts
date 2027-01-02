// @unocss-include
import { ChatComposerToolbarRightSlot, UiComposerService } from "@harness/chat-composer/ui";
import { defineSetup, inject, optionalInject } from "@harness/di";
import { UiSessionManagerService } from "@harness/session-manager/ui";
import { UiChatManagerService } from "@harness/ui-chat-manager";
import { UiCommandsService } from "@harness/ui-commands";
import { UiKeybindingsService } from "@harness/ui-keybindings";
import { UiSecondarySidebarService } from "@harness/ui-secondary-sidebar";
import { mergeStashIntoDraft, UiPromptStashService } from "./index.ts";
import { PROMPT_STASH_PANEL_ID, PromptStashUiBridge } from "./ui/bridge.ts";
import PromptStashPanel from "./ui/PromptStashPanel.vue";
import PromptStashToolbarSlot from "./ui/PromptStashToolbarSlot.vue";

export { PROMPT_STASH_PANEL_ID };

export const usePromptStashPanel = defineSetup(() => {
  const secondarySidebar = inject(UiSecondarySidebarService);
  const stash = inject(UiPromptStashService);
  const bridge = optionalInject(PromptStashUiBridge);

  secondarySidebar.usePanel({
    id: PROMPT_STASH_PANEL_ID,
    title: "Prompt Stash",
    icon: "i-codicon-archive",
    component: PromptStashPanel,
    titleActions: bridge
      ? [
          {
            id: "prompt-stash.new",
            title: "New Stash",
            icon: "i-codicon-add",
            run: () => bridge.requestCreate(),
          },
          {
            id: "prompt-stash.stash-current",
            title: "Stash Current Draft",
            icon: "i-codicon-fold-down",
            run: () => bridge.requestStashActive(),
          },
          {
            id: "prompt-stash.clear-all",
            title: "Clear All Stashed Prompts",
            icon: "i-codicon-clear-all",
            run: () => bridge.clearWithUndo(stash),
          },
        ]
      : undefined,
  });
});

export const usePromptStashComposerSlot = defineSetup(() => {
  ChatComposerToolbarRightSlot.use(PromptStashToolbarSlot);
});

export const usePromptStashCommands = defineSetup(() => {
  const stash = inject(UiPromptStashService);
  const secondarySidebar = optionalInject(UiSecondarySidebarService);
  const commands = optionalInject(UiCommandsService);
  const keybindings = optionalInject(UiKeybindingsService);
  const bridge = optionalInject(PromptStashUiBridge);
  const sessions = optionalInject(UiSessionManagerService);
  const chatManager = optionalInject(UiChatManagerService);

  if (keybindings && bridge) {
    const shortcuts = keybindings.use("promptStash", {
      stashOrPop: {
        label: "Stash or Pop Draft",
        category: "Prompt Stash",
        key: "mod+s",
        allowInInput: true,
      },
    });
    bridge.keybinding.value = shortcuts.stashOrPop;
  }

  const getActiveComposer = () => {
    const sessionId = sessions?.activeId.value;
    if (!sessionId || !chatManager) return undefined;
    return chatManager.scope(sessionId).getOptional(UiComposerService);
  };

  commands?.useCommand(
    "promptStash.open",
    () => {
      secondarySidebar?.open(PROMPT_STASH_PANEL_ID);
    },
    { title: "Open Prompt Stash", category: "Prompt Stash" },
  );
  commands?.useCommand(
    "promptStash.stashCurrent",
    () => {
      const composer = getActiveComposer();
      if (!composer || composer.draft.value.length === 0) return;
      const created = stash.push(composer.draft.value);
      if (created) composer.draft.value = [];
    },
    { title: "Stash Current Draft", category: "Prompt Stash" },
  );
  commands?.useCommand(
    "promptStash.popLatest",
    () => {
      const composer = getActiveComposer();
      if (!composer) return;
      const popped = stash.pop();
      if (!popped) return;
      composer.draft.value = mergeStashIntoDraft(composer.draft.value, popped.blocks);
      composer.requestFocus({ atEnd: true });
    },
    { title: "Pop Latest Stashed Prompt", category: "Prompt Stash" },
  );
  commands?.useCommand(
    "promptStash.clearAll",
    () => {
      if (bridge) bridge.clearWithUndo(stash);
      else stash.clear();
    },
    { title: "Clear All Stashed Prompts", category: "Prompt Stash" },
  );
});

export const usePromptStash = defineSetup(() => {
  usePromptStashPanel();
  usePromptStashComposerSlot();
  usePromptStashCommands();
});
