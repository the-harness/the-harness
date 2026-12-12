import { defineSetup } from "@harness/di";
import { ChatComposerHeaderSlot, ChatComposerToolbarLeftSlot } from "@harness/chat-composer/ui";
import AgentPresetHeaderSelector from "./AgentPresetHeaderSelector.vue";
import AgentPresetLockedBadge from "./AgentPresetLockedBadge.vue";

export const useAgentPresetHeaderSelectorSlot = defineSetup(() => {
  ChatComposerHeaderSlot.use(AgentPresetHeaderSelector);
});

export const useAgentPresetLockedBadgeSlot = defineSetup(() => {
  ChatComposerToolbarLeftSlot.use(AgentPresetLockedBadge);
});
