import { ChatToolCallSlot } from "@harness/chat-transcript/ui";
import { defineSetup } from "@harness/di";
import PtcToolContribution from "./PtcToolContribution.vue";

export const usePtcWorkbench = defineSetup(() => {
  ChatToolCallSlot.use(PtcToolContribution);
});
