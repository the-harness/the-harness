import { ChatComposerToolbarLeftSlot, UiComposerService } from "@harness/chat-composer/ui";
import { UiChatQueueService } from "@harness/chat-queue/ui";
import { defineSetup, optionalInject, useSetup } from "@harness/di";
import { UiChatManagerService } from "@harness/ui-chat-manager";
import { watch } from "vue";
import { formatMissingModelError } from "../types.ts";
import { UiModelSelectionService } from "./index.ts";
import ModelPickerSlot from "./ModelPickerSlot.vue";

export const useModelPickerSlot = defineSetup(() => {
  ChatComposerToolbarLeftSlot.use(ModelPickerSlot);

  const chatManager = optionalInject(UiChatManagerService);
  const modelSelection = optionalInject(UiModelSelectionService);
  if (!chatManager || !modelSelection) return;

  chatManager.hooks.setupChat.use(({ sessionId }, next) => {
    next();
    useSetup(() => {
      const composer = optionalInject(UiComposerService);
      if (!composer) return;
      const selection = modelSelection.forSession(sessionId);
      let lastNotice = "";

      composer.hooks.submit.use(async (_, nextSubmit) => {
        // Non-draft sessions validate model selection in the backend ChatQueueService.submit() guard.
        if (chatManager.scope(sessionId).getOptional(UiChatQueueService)) return nextSubmit();
        await selection.ensureModels();
        const models = selection.models.value;
        if (!selection.model.value) {
          lastNotice = formatMissingModelError(models.length > 0);
          composer.notice.value = lastNotice;
          return false;
        }
        if (lastNotice && composer.notice.value === lastNotice) {
          composer.notice.value = "";
          lastNotice = "";
        }
        return nextSubmit();
      });

      watch(selection.model, (nextModel) => {
        if (nextModel && lastNotice && composer.notice.value === lastNotice) {
          composer.notice.value = "";
          lastNotice = "";
        }
      });
    });
  });
});
