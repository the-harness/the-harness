import { ChatComposerToolbarRightSlot } from "@harness/chat-composer/ui";
import { defineSetup } from "@harness/di";
import KimiPlanComposerSlot from "./components/KimiPlanComposerSlot.vue";

export const useKimiPlanComposerSlot = defineSetup(() => {
  ChatComposerToolbarRightSlot.use(KimiPlanComposerSlot);
});
