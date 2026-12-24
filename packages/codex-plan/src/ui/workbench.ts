import { ChatComposerToolbarRightSlot } from "@harness/chat-composer/ui";
import { defineSetup, optionalInject, useServices } from "@harness/di";
import { UiChatManagerService } from "@harness/ui-chat-manager";
import CodexPlanComposerSlot from "./components/CodexPlanComposerSlot.vue";
import { UiCodexPlanService } from "./service.ts";

export const useCodexPlanComposerSlot = defineSetup(() => {
  ChatComposerToolbarRightSlot.use(CodexPlanComposerSlot);
  optionalInject(UiChatManagerService)?.hooks.setupChat.use((_, next) => {
    useServices([UiCodexPlanService]);
    next();
  });
});
