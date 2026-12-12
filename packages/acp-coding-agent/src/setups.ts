import { AgentPresetRegistry } from "@harness/agent-preset";
import { defineSetup, inject } from "@harness/di";
import { createAcpAgentPreset, type AcpAgentPresetOptions } from "./preset.ts";

export const useAcpAgentPreset = defineSetup((options: AcpAgentPresetOptions) => {
  inject(AgentPresetRegistry).usePreset(createAcpAgentPreset(options));
});
