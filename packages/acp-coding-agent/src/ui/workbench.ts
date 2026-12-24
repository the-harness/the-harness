import { ChatComposerToolbarLeftSlot } from "@harness/chat-composer/ui";
import { defineSetup } from "@harness/di";
import AcpModePicker from "./AcpModePicker.vue";

export const useAcpModePickerSlot = defineSetup(() => {
  ChatComposerToolbarLeftSlot.use(AcpModePicker);
});
