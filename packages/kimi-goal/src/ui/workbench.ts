import { useServices } from "@harness/di";
import { ChatComposerToolbarRightSlot } from "@harness/ui-composer";
import KimiGoalComposerSlot from "./components/KimiGoalComposerSlot.vue";
import { UiKimiGoalService } from "./service.ts";

export function useKimiGoalWorkbench(): void {
  useServices([UiKimiGoalService]);
  ChatComposerToolbarRightSlot.use(KimiGoalComposerSlot);
}
