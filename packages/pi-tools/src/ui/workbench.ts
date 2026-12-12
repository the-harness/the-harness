import { defineSetup } from "@harness/di";
import { ChatToolCallSlot } from "@harness/chat-transcript/ui";
import PiToolsContribution from "./PiToolsContribution.vue";

export const usePiToolsWorkbench = defineSetup(() => {
  ChatToolCallSlot.use(PiToolsContribution);
});
