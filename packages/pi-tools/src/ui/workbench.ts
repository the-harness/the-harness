import { defineSetup } from "@harness/di";
import { ChatToolCallSlot } from "@harness/ui-chat-transcript";
import PiToolsContribution from "./PiToolsContribution.vue";

export const usePiToolsWorkbench = defineSetup(() => {
  ChatToolCallSlot.use(PiToolsContribution);
});
