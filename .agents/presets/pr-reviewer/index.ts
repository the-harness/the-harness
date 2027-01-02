import type { AgentPresetId } from "@harness/agent-preset/types";
import { brand } from "@harness/brand";
import { BuiltinSkillsService } from "@harness/builtin-skills";
import { ContextInjectionService } from "@harness/context-injection";
import { inject, optionalInject } from "@harness/di";
import { SystemMessage, TextBlock } from "@harness/llm";
import { TheAgentPreset } from "@harness/the-agent-preset";
import { variant } from "@harness/variants";
import CHECKLIST from "./checklist.md?raw";
import PROMPT from "./prompt.md?raw";

@variant("local:preset:pr-reviewer")
export class PrReviewerPreset extends TheAgentPreset {
  override get id(): AgentPresetId {
    return brand<AgentPresetId>("pr-reviewer");
  }

  override get name(): string {
    return "PR Reviewer";
  }

  override get description(): string {
    return "Read-only verification and deep-review agent for isolated PR worktrees";
  }

  override prepare(): void {
    super.prepare();
    optionalInject(BuiltinSkillsService)?.useSkill("pr-review-checklist", {
      "SKILL.md": CHECKLIST,
    });
  }

  override setup(): void {
    super.setup();
    inject(ContextInjectionService).useSource("preset:pr-reviewer:prompt", () =>
      SystemMessage.create({
        sectionId: "preset:pr-reviewer",
        content: [TextBlock.create({ text: PROMPT })],
      }),
    );
  }
}

export default PrReviewerPreset;
