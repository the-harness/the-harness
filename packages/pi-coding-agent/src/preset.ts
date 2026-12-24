import { AgentPreset, type AgentPresetIcon } from "@harness/agent-preset";
import type { AgentPresetId } from "@harness/agent-preset/types";
import { brand } from "@harness/brand";
import { useCompactionNotice } from "@harness/compaction-notice/setups";
import { useContextSize } from "@harness/context-size/setups";
import { inject, useServices } from "@harness/di";
import { useMcp } from "@harness/mcp/setups";
import {
  useCompactionConstructMessagesHook,
  useCompactionHandleErrorHook,
} from "@harness/pi-compaction/setups";
import { PiPromptService } from "@harness/pi-prompt";
import {
  usePiAgentsMdSearchDir,
  usePiLegacyPromptCompactionFilterHook,
  usePiProjectSkillsRoot,
  usePiPromptPrepareMessagesHook,
  usePiUserSkillsRoot,
} from "@harness/pi-prompt/setups";
import {
  useBashTool,
  useEditTool,
  useFindTool,
  useGrepTool,
  useLsTool,
  usePiExecutorTargets,
  useReadTool,
  useWriteTool,
} from "@harness/pi-tools/setups";
import {
  useToolCallBatchDedupHook,
  useToolCallCompaction,
  useToolCallDeclarationsHook,
  useToolCallExecuteHook,
} from "@harness/tool-call/setups";
import { variant } from "@harness/variants";

const piIcon: AgentPresetIcon = {
  src: `data:image/svg+xml,${encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 4 4" shape-rendering="crispEdges"><rect x="0" y="0" width="3" height="1" fill="rgb(228 138 122)"/><rect x="2" y="1" width="1" height="1" fill="rgb(228 138 122)"/><rect x="0" y="1" width="1" height="3" fill="rgb(79 142 179)"/><rect x="1" y="2" width="1" height="1" fill="rgb(79 142 179)"/><rect x="3" y="2" width="1" height="2" fill="rgb(234 182 93)"/></svg>',
  )}`,
};

@variant("core:pi-coding-agent:preset")
export class PiCodingAgentPreset extends AgentPreset {
  override get name(): string {
    return "Pi Coding Agent";
  }

  override get description(): string {
    return "Coding assistant aligned with pi-coding-agent";
  }

  override get icon(): AgentPresetIcon {
    return piIcon;
  }

  override setup(): void {
    useServices([PiPromptService]);

    useCompactionNotice();
    useContextSize();

    usePiAgentsMdSearchDir();
    usePiUserSkillsRoot();
    usePiProjectSkillsRoot();

    usePiPromptPrepareMessagesHook();
    usePiLegacyPromptCompactionFilterHook();
    useCompactionConstructMessagesHook({
      maxTokens: inject(PiPromptService).resolveCompactionBudget(),
    });
    useCompactionHandleErrorHook();

    useToolCallDeclarationsHook();
    useToolCallBatchDedupHook();
    useToolCallExecuteHook();
    useToolCallCompaction();

    useMcp();
    usePiExecutorTargets(() => {
      useReadTool();
      useBashTool();
      useEditTool();
      useWriteTool();
      useGrepTool();
      useFindTool();
      useLsTool();
    });
  }
}

export function createPiCodingAgentPreset(): PiCodingAgentPreset {
  return PiCodingAgentPreset.create({
    id: brand<AgentPresetId>("pi-coding-agent"),
  });
}

export default createPiCodingAgentPreset();
