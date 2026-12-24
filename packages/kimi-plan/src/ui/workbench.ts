import { ChatComposerToolbarRightSlot } from "@harness/chat-composer/ui";
import { defineSetup, optionalInject, useServices } from "@harness/di";
import { UiChatManagerService } from "@harness/ui-chat-manager";
import KimiPlanComposerSlot from "./components/KimiPlanComposerSlot.vue";
import { UiKimiPlanService } from "./service.ts";

export const useKimiPlanComposerSlot = defineSetup(() => {
  ChatComposerToolbarRightSlot.use(KimiPlanComposerSlot);
  optionalInject(UiChatManagerService)?.hooks.setupChat.use((_, next) => {
    useServices([UiKimiPlanService]);
    next();
  });
});
