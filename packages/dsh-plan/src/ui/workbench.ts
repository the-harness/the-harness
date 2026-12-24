import { ChatComposerToolbarRightSlot } from "@harness/chat-composer/ui";
import { defineSetup, optionalInject, useServices } from "@harness/di";
import { UiChatManagerService } from "@harness/ui-chat-manager";
import DshPlanComposerSlot from "./components/DshPlanComposerSlot.vue";
import { UiDshPlanService } from "./service.ts";

export const useDshPlanComposerSlot = defineSetup(() => {
  ChatComposerToolbarRightSlot.use(DshPlanComposerSlot);
  optionalInject(UiChatManagerService)?.hooks.setupChat.use((_, next) => {
    useServices([UiDshPlanService]);
    next();
  });
});
