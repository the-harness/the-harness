import { AgentPresetRegistry } from "@harness/agent-preset";
import { defineSetup, inject } from "@harness/di";
import { createDshCodingAgentPreset, type DshCodingAgentOptions } from "./preset.ts";

export const useDshCodingAgentPreset = defineSetup((options: DshCodingAgentOptions = {}) => {
  inject(AgentPresetRegistry).usePreset(createDshCodingAgentPreset(options));
});
