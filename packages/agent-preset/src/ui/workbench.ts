import { defineSetup, optionalInject, trackSetupDependency, useSetup } from "@harness/di";
import { ChatComposerHeaderSlot, ChatComposerToolbarLeftSlot } from "@harness/chat-composer/ui";
import type { SessionId } from "@harness/session-manager/types";
import { UiChatManagerService } from "@harness/ui-chat-manager";
import { UiSettingsService } from "@harness/ui-settings";
import { computed } from "vue";
import type { AgentPresetId } from "../types.ts";
import { UiAgentPresetService } from "./index.ts";
import AgentPresetHeaderSelector from "./AgentPresetHeaderSelector.vue";
import AgentPresetLockedBadge from "./AgentPresetLockedBadge.vue";
import AgentPresetSettingsSection from "./AgentPresetSettingsSection.vue";

export interface AgentPresetChatSetupOptions {
  readonly requireActive?: boolean;
}

export const useAgentPresetHeaderSelectorSlot = defineSetup(() => {
  ChatComposerHeaderSlot.use(AgentPresetHeaderSelector);
});

export const useAgentPresetLockedBadgeSlot = defineSetup(() => {
  ChatComposerToolbarLeftSlot.use(AgentPresetLockedBadge);
});

export const useAgentPresetSettingsSection = defineSetup(() => {
  optionalInject(UiSettingsService)?.use({
    id: "agent-preset",
    label: "Coding Agent",
    display: "inline",
    component: AgentPresetSettingsSection,
  });
});

export const useAgentPresetChatSetup = defineSetup(
  (
    presetId: AgentPresetId | string,
    setup: (chat: { readonly sessionId: SessionId }) => void,
    options?: AgentPresetChatSetupOptions,
  ) => {
    const chatManager = optionalInject(UiChatManagerService);
    const agentPresets = optionalInject(UiAgentPresetService);
    if (!chatManager || !agentPresets) return;
    const requireActive = options?.requireActive === true;

    chatManager.hooks.setupChat.use((chat, next) => {
      next();
      const selection = agentPresets.forSession(chat.sessionId);
      const activePresetId = computed(() => selection.selectedPreset.value?.id);
      useSetup(() => {
        if (trackSetupDependency(() => activePresetId.value) !== presetId) return;
        if (requireActive && !trackSetupDependency(() => selection.isPresetLocked.value)) return;
        setup(chat);
      });
    });
  },
);
