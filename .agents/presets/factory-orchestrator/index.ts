import type { AgentPresetId } from "@harness/agent-preset/types";
import { brand } from "@harness/brand";
import { ContextInjectionService } from "@harness/context-injection";
import { inject } from "@harness/di";
import { SystemMessage, TextBlock } from "@harness/llm";
import { TheAgentPreset } from "@harness/the-agent-preset";
import { variant } from "@harness/variants";
import PROMPT from "./prompt.md?raw";

@variant("local:preset:factory-orchestrator")
export class FactoryOrchestratorPreset extends TheAgentPreset {
  override get id(): AgentPresetId {
    return brand<AgentPresetId>("factory-orchestrator");
  }

  override get name(): string {
    return "Factory Orchestrator";
  }

  override get description(): string {
    return "Coordinates Dev, Review, and Bug Hunting sessions and escalates only irreducible human decisions to the Decision Queue";
  }

  override setup(): void {
    super.setup();
    inject(ContextInjectionService).useSource("preset:factory-orchestrator:prompt", () =>
      SystemMessage.create({
        sectionId: "preset:factory-orchestrator",
        content: [TextBlock.create({ text: PROMPT })],
      }),
    );
  }
}

export default FactoryOrchestratorPreset;
