import { ChatComposerToolbarRightSlot } from "@harness/chat-composer/ui";
import { defineSetup, useServices } from "@harness/di";
import KimiGoalComposerSlot from "./components/KimiGoalComposerSlot.vue";
import { UiKimiGoalService } from "./service.ts";

export const useKimiGoalComposerSlot = defineSetup(() => {
  useServices([UiKimiGoalService]);
  ChatComposerToolbarRightSlot.use(KimiGoalComposerSlot);
});
