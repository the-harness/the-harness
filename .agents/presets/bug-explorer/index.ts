import type { AgentPresetId } from "@harness/agent-preset/types";
import { brand } from "@harness/brand";
import { BuiltinSkillsService } from "@harness/builtin-skills";
import { ContextInjectionService } from "@harness/context-injection";
import { inject, optionalInject } from "@harness/di";
import { SystemMessage, TextBlock } from "@harness/llm";
import { TheAgentPreset } from "@harness/the-agent-preset";
import { variant } from "@harness/variants";
import PLAYBOOK from "./playbook.md?raw";
import PROMPT from "./prompt.md?raw";

@variant("local:preset:bug-explorer")
export class BugExplorerPreset extends TheAgentPreset {
  override get id(): AgentPresetId {
    return brand<AgentPresetId>("bug-explorer");
  }

  override get name(): string {
    return "Bug Explorer";
  }

  override get description(): string {
    return "Tests-only bug discovery agent using diff/reference probes, sibling sweeps, UI dogfooding, and trajectory mining";
  }

  override prepare(): void {
    super.prepare();
    optionalInject(BuiltinSkillsService)?.useSkill("bug-discovery-playbook", {
      "SKILL.md": PLAYBOOK,
    });
  }

  override setup(): void {
    super.setup();
    inject(ContextInjectionService).useSource("preset:bug-explorer:prompt", () =>
      SystemMessage.create({
        sectionId: "preset:bug-explorer",
        content: [TextBlock.create({ text: PROMPT })],
      }),
    );
  }
}

export default BugExplorerPreset;
