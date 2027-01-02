import { ChatComposerToolbarRightSlot } from "@harness/chat-composer/ui";
import { defineSetup, useServices } from "@harness/di";
import CodexPlanComposerSlot from "./components/CodexPlanComposerSlot.vue";
import { UiCodexPlanService } from "./service.ts";

export const useCodexPlanComposerSlot = defineSetup(() => {
  useServices([UiCodexPlanService]);
  ChatComposerToolbarRightSlot.use(CodexPlanComposerSlot);
});
