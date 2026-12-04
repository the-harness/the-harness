import { defineSetup } from "@harness/di";
import { ChatComposerHeaderSlot, ChatComposerToolbarLeftSlot } from "@harness/ui-composer";
import AgentPresetHeaderSelector from "./AgentPresetHeaderSelector.vue";
import AgentPresetLockedBadge from "./AgentPresetLockedBadge.vue";

export const useAgentPresetWorkbench = defineSetup(() => {
  ChatComposerHeaderSlot.use(AgentPresetHeaderSelector);
  ChatComposerToolbarLeftSlot.use(AgentPresetLockedBadge);
});
