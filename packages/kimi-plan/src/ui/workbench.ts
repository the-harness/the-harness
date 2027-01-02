import { ChatComposerToolbarRightSlot } from "@harness/chat-composer/ui";
import { defineSetup, useServices } from "@harness/di";
import KimiPlanComposerSlot from "./components/KimiPlanComposerSlot.vue";
import { UiKimiPlanService } from "./service.ts";

export const useKimiPlanComposerSlot = defineSetup(() => {
  useServices([UiKimiPlanService]);
  ChatComposerToolbarRightSlot.use(KimiPlanComposerSlot);
});
