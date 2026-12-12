import { defineSetup } from "@harness/di";
import { ChatComposerToolbarLeftSlot } from "@harness/chat-composer/ui";
import ModelPickerSlot from "./ModelPickerSlot.vue";

export const useModelPickerSlot = defineSetup(() => {
  ChatComposerToolbarLeftSlot.use(ModelPickerSlot);
});
