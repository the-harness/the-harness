import { AgentPresetRegistry } from "@harness/agent-preset";
import { defineSetup, inject } from "@harness/di";
import { createCodexCodingAgentPreset, type CodexCodingAgentOptions } from "./preset.ts";

export const useCodexCodingAgentPreset = defineSetup((options: CodexCodingAgentOptions = {}) => {
  inject(AgentPresetRegistry).usePreset(createCodexCodingAgentPreset(options));
});
