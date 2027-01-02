import { ChatComposerToolbarRightSlot } from "@harness/chat-composer/ui";
import { defineSetup, useServices } from "@harness/di";
import DshPlanComposerSlot from "./components/DshPlanComposerSlot.vue";
import { UiDshPlanService } from "./service.ts";

export const useDshPlanComposerSlot = defineSetup(() => {
  useServices([UiDshPlanService]);
  ChatComposerToolbarRightSlot.use(DshPlanComposerSlot);
});
