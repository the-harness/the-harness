import { ChatComposerToolbarRightSlot } from "@harness/chat-composer/ui";
import { defineSetup } from "@harness/di";
import DshPlanComposerSlot from "./components/DshPlanComposerSlot.vue";

export const useDshPlanComposerSlot = defineSetup(() => {
  ChatComposerToolbarRightSlot.use(DshPlanComposerSlot);
});
