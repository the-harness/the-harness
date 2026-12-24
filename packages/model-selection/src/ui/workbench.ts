import { ChatComposerToolbarLeftSlot, UiComposerService } from "@harness/chat-composer/ui";
import { defineSetup, inject, optionalInject, useSetup } from "@harness/di";
import { UiChatManagerService } from "@harness/ui-chat-manager";
import { watch } from "vue";
import { UiModelSelectionService } from "./index.ts";
import ModelPickerSlot from "./ModelPickerSlot.vue";

export const useModelPickerSlot = defineSetup(() => {
  ChatComposerToolbarLeftSlot.use(ModelPickerSlot);

  const chatManager = optionalInject(UiChatManagerService);
  const modelSelection = optionalInject(UiModelSelectionService);
  if (!chatManager || !modelSelection) return;

  chatManager.hooks.setupChat.use(({ sessionId }, next) => {
    useSetup(() => {
      const composer = inject(UiComposerService);
      const selection = modelSelection.forSession(sessionId);
      let lastNotice = "";

      composer.hooks.validateSend.use(async (_, nextValidate) => {
        await selection.ensureModels();
        const models = selection.models.value;
        if (!selection.model.value) {
          lastNotice =
            models.length === 0
              ? "No model configured. Configure a model provider in Settings to send messages."
              : "Select a model before sending a message.";
          return lastNotice;
        }
        return nextValidate();
      });

      watch(selection.model, (nextModel) => {
        if (nextModel && lastNotice && composer.notice.value === lastNotice) {
          composer.notice.value = "";
          lastNotice = "";
        }
      });
    });

    next();
  });
});
