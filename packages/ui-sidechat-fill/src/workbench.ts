import { defineSetup, useServices } from "@harness/di";
import { ChatTurnActionsSlot } from "@harness/ui-chat-transcript";
import { UiSidechatFillService } from "./index.ts";
import FillToMainButton from "./FillToMainButton.vue";

export const useSidechatFillWorkbench = defineSetup(() => {
  useServices([UiSidechatFillService]);
  ChatTurnActionsSlot.use(FillToMainButton);
});
