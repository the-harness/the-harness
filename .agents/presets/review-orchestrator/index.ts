import type { AgentPresetId } from "@harness/agent-preset/types";
import { brand } from "@harness/brand";
import { ContextInjectionService } from "@harness/context-injection";
import { inject } from "@harness/di";
import { SystemMessage, TextBlock } from "@harness/llm";
import { TheAgentPreset } from "@harness/the-agent-preset";
import { variant } from "@harness/variants";
import PROMPT from "./prompt.md?raw";

@variant("local:preset:review-orchestrator")
export class ReviewOrchestratorPreset extends TheAgentPreset {
  override get id(): AgentPresetId {
    return brand<AgentPresetId>("review-orchestrator");
  }

  override get name(): string {
    return "Review Orchestrator";
  }

  override get description(): string {
    return "Orchestrates isolated PR reviews, blocker bounces, serialized merges, and worktree GC";
  }

  override setup(): void {
    super.setup();
    inject(ContextInjectionService).useSource("preset:review-orchestrator:prompt", () =>
      SystemMessage.create({
        sectionId: "preset:review-orchestrator",
        content: [TextBlock.create({ text: PROMPT })],
      }),
    );
  }
}

export default ReviewOrchestratorPreset;
