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

@variant("local:preset:bug-judge")
export class BugJudgePreset extends TheAgentPreset {
  override get id(): AgentPresetId {
    return brand<AgentPresetId>("bug-judge");
  }

  override get name(): string {
    return "Bug Judge";
  }

  override get description(): string {
    return "Skeptical bug verification judge that audits explorer PoVs in clean detached worktrees";
  }

  override prepare(): void {
    super.prepare();
    optionalInject(BuiltinSkillsService)?.useSkill("bug-judge-checklist", {
      "SKILL.md": CHECKLIST,
    });
  }

  override setup(): void {
    super.setup();
    inject(ContextInjectionService).useSource("preset:bug-judge:prompt", () =>
      SystemMessage.create({
        sectionId: "preset:bug-judge",
        content: [TextBlock.create({ text: PROMPT })],
      }),
    );
  }
}

export default BugJudgePreset;
