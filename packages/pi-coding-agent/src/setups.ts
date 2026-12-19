import { AgentPresetRegistry } from "@harness/agent-preset";
import { defineSetup, inject } from "@harness/di";
import { createPiCodingAgentPreset, type PiCodingAgentOptions } from "./preset.ts";

export const usePiCodingAgentPreset = defineSetup((options: PiCodingAgentOptions = {}) => {
  inject(AgentPresetRegistry).usePreset(createPiCodingAgentPreset(options));
});
