import { UiAgentPresetService } from "@harness/agent-preset/ui";
import { ChatComposerToolbarLeftSlot, UiComposerService } from "@harness/chat-composer/ui";
import { defineSetup, inject, optionalInject } from "@harness/di";
import { UiChatManagerService } from "@harness/ui-chat-manager";
import { watch } from "vue";
import { UiModelSelectionService } from "./index.ts";
import ModelPickerSlot from "./ModelPickerSlot.vue";

export const useModelPickerSlot = defineSetup(() => {
  ChatComposerToolbarLeftSlot.use(ModelPickerSlot);

  const chatManager = optionalInject(UiChatManagerService);
  const modelSelection = optionalInject(UiModelSelectionService);
  const agentPresets = optionalInject(UiAgentPresetService);
  if (!chatManager || !modelSelection) return;

  chatManager.hooks.setupChat.use(({ sessionId }, next) => {
    const composer = inject(UiComposerService);
    const selection = modelSelection.forSession(sessionId);
    const presetSelection = agentPresets?.forSession(sessionId);
    let lastNotice = "";

    composer.hooks.validateSend.use(async (_, nextValidate) => {
      await selection.ensureModels();
      const models = selection.models.value;
      const preset = presetSelection?.selectedPreset.value ?? agentPresets?.selectedPreset.value;
      const isAgentManaged = Boolean(preset?.modelManaged) && models.length === 0;
      if (!isAgentManaged && !selection.model.value) {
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

    next();
  });
});
