import { ChatToolCallSlot } from "@harness/chat-transcript/ui";
import { defineSetup } from "@harness/di";
import CodexCodeModeToolContribution from "./CodexCodeModeToolContribution.vue";

export const useCodexCodeModeWorkbench = defineSetup(() => {
  ChatToolCallSlot.use(CodexCodeModeToolContribution);
});
