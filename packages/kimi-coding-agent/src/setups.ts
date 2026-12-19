import { AgentPresetRegistry } from "@harness/agent-preset";
import { defineSetup, inject } from "@harness/di";
import { createKimiCodingAgentPreset, type KimiCodingAgentOptions } from "./preset.ts";

export const useKimiCodingAgentPreset = defineSetup((options: KimiCodingAgentOptions = {}) => {
  inject(AgentPresetRegistry).usePreset(createKimiCodingAgentPreset(options));
});
