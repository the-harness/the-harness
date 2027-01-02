import { ChatComposerToolbarRightSlot } from "@harness/chat-composer/ui";
import { defineSetup, useServices } from "@harness/di";
import AsrMicButton from "./AsrMicButton.vue";
import { UiAsrService } from "./index.ts";

export const useAsrComposerSlot = defineSetup(() => {
  useServices([UiAsrService]);
  ChatComposerToolbarRightSlot.use(AsrMicButton);
});
