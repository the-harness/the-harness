import { ChatComposerToolbarRightSlot } from "@harness/chat-composer/ui";
import { defineSetup } from "@harness/di";
import KimiGoalComposerSlot from "./components/KimiGoalComposerSlot.vue";

export const useKimiGoalComposerSlot = defineSetup(() => {
  ChatComposerToolbarRightSlot.use(KimiGoalComposerSlot);
});
