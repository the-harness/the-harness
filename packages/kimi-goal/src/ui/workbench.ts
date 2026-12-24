import { ChatComposerToolbarRightSlot } from "@harness/chat-composer/ui";
import { defineSetup, optionalInject, useServices } from "@harness/di";
import { UiChatManagerService } from "@harness/ui-chat-manager";
import KimiGoalComposerSlot from "./components/KimiGoalComposerSlot.vue";
import { UiKimiGoalService } from "./service.ts";

export const useKimiGoalComposerSlot = defineSetup(() => {
  ChatComposerToolbarRightSlot.use(KimiGoalComposerSlot);
  optionalInject(UiChatManagerService)?.hooks.setupChat.use((_, next) => {
    useServices([UiKimiGoalService]);
    next();
  });
});
