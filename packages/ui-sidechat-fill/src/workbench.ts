import { defineSetup } from "@harness/di";
import { ChatTurnActionsSlot } from "@harness/chat-transcript/ui";
import FillToMainButton from "./FillToMainButton.vue";

export const useSidechatFillTurnButton = defineSetup(() => {
  ChatTurnActionsSlot.use(FillToMainButton);
});
