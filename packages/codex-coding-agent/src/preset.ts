import { AgentPreset, type AgentPresetIcon } from "@harness/agent-preset";
import type { AgentPresetId } from "@harness/agent-preset/types";
import { brand } from "@harness/brand";
import { CodexApplyPatchService } from "@harness/codex-apply-patch";
import { type CodexCodeModeToolMode } from "@harness/codex-code-mode";
import {
  useCodexCodeModePrepareMessagesHook,
  useCodexCodeModeServices,
  useCodexCodeModeToolExecuteHook,
  useCodexExecTool,
  useCodexToolSearchTool,
  useCodexWaitTool,
} from "@harness/codex-code-mode/setups";
import { CodexCompactionService } from "@harness/codex-compaction";
import {
  useCodexCompactionConstructMessagesHook,
  useCodexCompactionHandleErrorHook,
} from "@harness/codex-compaction/setups";
import { CodexMultiAgentService, isCodexSubagent } from "@harness/codex-multi-agent";
import {
  useCodexListAgentsTool,
  useCodexMultiAgentBatchMessagesHook,
  useCodexMultiAgentIdleHook,
  useCodexSendMessageTool,
  useCodexWaitAgentTool,
  useFollowupTaskTool,
  useInterruptAgentTool,
  useSpawnAgentTool,
} from "@harness/codex-multi-agent/setups";
import { CodexPlanService, type CodexCollaborationMode } from "@harness/codex-plan";
import {
  useCodexPlanCollaborationModeSource,
  useCodexPlanRpc,
  useCodexPlanSlashCommand,
  useCodexPlanStateSync,
  useCodexPlanToolExecuteHook,
} from "@harness/codex-plan/setups";
import {
  CodexPromptService,
  type CodexApprovalPolicy,
  type CodexSandboxMode,
} from "@harness/codex-prompt";
import {
  useCodexAgentsMdContextSource,
  useCodexAgentsMdSearchDir,
  useCodexEnvironmentContextSource,
  useCodexPromptPrepareMessagesHook,
  useCodexUserSkillsRoot,
} from "@harness/codex-prompt/setups";
import { CodexWorkspaceTools, shouldEnableRequestUserInput } from "@harness/codex-tools";
import {
  useApplyPatchTool,
  useExecCommandTool,
  useRequestUserInputTool,
  useUpdatePlanTool,
  useViewImageTool,
  useWebSearchTool,
  useWriteStdinTool,
} from "@harness/codex-tools/setups";
import { useCompactionNotice } from "@harness/compaction-notice/setups";
import { ContextInjectionService } from "@harness/context-injection";
import {
  useContextInjectionSeedHook,
  useContextInjectionUpdateHook,
} from "@harness/context-injection/setups";
import { useContextSize } from "@harness/context-size/setups";
import {
  createDescriptor,
  inject,
  optionalInject,
  trackSetupDependency,
  useServices,
  useSetup,
} from "@harness/di";
import { useExecutorTargets } from "@harness/executor-manager";
import { JobService } from "@harness/jobs";
import { useMcp } from "@harness/mcp/setups";
import {
  useToolCallBatchDedupHook,
  useToolCallCompaction,
  useToolCallDeclarationsHook,
  useToolCallExecuteHook,
} from "@harness/tool-call/setups";
import { TransportClient } from "@harness/transport";
import { variant } from "@harness/variants";

const codexIcon: AgentPresetIcon = {
  src: `data:image/svg+xml,${encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24"><path fill="currentColor" d="M22.282 9.821a5.985 5.985 0 0 0-.516-4.91 6.046 6.046 0 0 0-6.51-2.9A6.065 6.065 0 0 0 4.981 4.18a5.985 5.985 0 0 0-3.998 2.9 6.046 6.046 0 0 0 .743 7.097 5.98 5.98 0 0 0 .51 4.911 6.051 6.051 0 0 0 6.515 2.9A5.985 5.985 0 0 0 13.26 24a6.056 6.056 0 0 0 5.772-4.206 5.99 5.99 0 0 0 3.997-2.9 6.056 6.056 0 0 0-.747-7.073zM13.26 22.43a4.476 4.476 0 0 1-2.876-1.04l.141-.081 4.779-2.758a.795.795 0 0 0 .392-.681v-6.737l2.02 1.168a.071.071 0 0 1 .038.052v5.583a4.504 4.504 0 0 1-4.494 4.494zM3.6 18.304a4.47 4.47 0 0 1-.535-3.014l.142.085 4.783 2.759a.771.771 0 0 0 .78 0l5.843-3.369v2.332a.08.08 0 0 1-.033.062L9.74 19.95a4.5 4.5 0 0 1-6.14-1.646zM2.34 7.896a4.485 4.485 0 0 1 2.366-1.973V11.6a.766.766 0 0 0 .388.676l5.815 3.355-2.02 1.168a.076.076 0 0 1-.071 0l-4.83-2.786A4.504 4.504 0 0 1 2.34 7.872zm16.597 3.855l-5.833-3.387L15.119 7.2a.076.076 0 0 1 .071 0l4.83 2.791a4.494 4.494 0 0 1-.676 8.105v-5.678a.79.79 0 0 0-.407-.667zm2.01-3.023l-.141-.085-4.774-2.782a.776.776 0 0 0-.785 0L9.409 9.23V6.897a.066.066 0 0 1 .028-.061l4.83-2.787a4.5 4.5 0 0 1 6.68 4.66zm-12.64 4.135l-2.02-1.164a.08.08 0 0 1-.038-.057V6.075a4.5 4.5 0 0 1 7.375-3.453l-.142.08L8.704 5.46a.795.795 0 0 0-.393.681zm1.097-2.365l2.602-1.5 2.607 1.5v2.999l-2.597 1.5-2.607-1.5z"/></svg>',
  )}`,
  monochrome: true,
};

export interface CodexCodingAgentOptions {
  readonly instructions?: string;
  readonly developerInstructions?: string;
  readonly compactPrompt?: string;
  readonly updatePlan?: boolean;
  readonly mode?: CodexCollaborationMode;
  readonly interactive?: boolean;
  readonly defaultModeRequestUserInput?: boolean;
  readonly viewImage?: boolean;
  readonly webSearch?: boolean;
  readonly includePermissionsInstructions?: boolean;
  readonly includeCollaborationMode?: boolean;
  readonly includeEnvironmentContext?: boolean;
  readonly includeEnvironmentContextTime?: boolean;
  readonly approvalPolicy?: CodexApprovalPolicy;
  readonly sandboxMode?: CodexSandboxMode;
  readonly networkAccess?: boolean;
  readonly writableRoots?: readonly string[];
  readonly projectDocMaxBytes?: number;
  readonly registerTools?: boolean;
  readonly automaticPromptUpdates?: boolean;
  readonly autoCompactTokenLimit?: number;
  readonly multiAgent?: boolean;
  readonly codeMode?: boolean | CodexCodeModeToolMode;
}

@variant("core:codex-coding-agent:preset")
export class CodexCodingAgentPreset extends AgentPreset {
  declare readonly options?: CodexCodingAgentOptions;

  override get name(): string {
    return "Codex";
  }

  override get description(): string {
    return "Codex-style coding assistant for editing files and running commands";
  }

  override get icon(): AgentPresetIcon {
    return codexIcon;
  }

  override setup(): void {
    const options = this.options ?? {};
    const isSubagent = options.multiAgent === true && isCodexSubagent();

    useServices([
      JobService,
      CodexApplyPatchService,
      ContextInjectionService,
      createDescriptor(CodexPromptService, options),
    ]);
    const prompt = inject(CodexPromptService);
    useServices([
      createDescriptor(CodexCompactionService, {
        baseInstructions: () => prompt.renderBaseInstructions(),
        compactPrompt: options.compactPrompt,
      }),
    ]);

    useContextSize();
    useCompactionNotice();

    useCodexAgentsMdSearchDir();
    useCodexUserSkillsRoot();

    useContextInjectionSeedHook();
    useContextInjectionUpdateHook();
    useCodexAgentsMdContextSource();
    if (options.includeEnvironmentContext !== false) {
      useCodexEnvironmentContextSource();
    }

    if (!isSubagent) {
      useServices([CodexPlanService]);
      const codexPlan = inject(CodexPlanService);
      if (options.mode === "plan" && codexPlan.mode.value !== "plan") {
        codexPlan.setMode("plan");
      }
      useCodexPlanSlashCommand();
      useCodexPlanStateSync();
      useCodexPlanRpc();
      useCodexPlanCollaborationModeSource();
      useCodexPlanToolExecuteHook({
        defaultModeRequestUserInput: options.defaultModeRequestUserInput,
      });
    }

    useCodexPromptPrepareMessagesHook();
    useToolCallDeclarationsHook();
    useToolCallBatchDedupHook();
    useToolCallExecuteHook();
    useToolCallCompaction();
    useCodexCompactionConstructMessagesHook({ maxTokens: prompt.resolveMaxActiveTokens() });
    useCodexCompactionHandleErrorHook();

    if (options.registerTools !== false) {
      if (options.webSearch !== false) useWebSearchTool();
      if (options.updatePlan === true) useUpdatePlanTool();
      if (shouldEnableRequestUserInput({ ...options, isSubagent })) {
        useRequestUserInputTool();
      } else if (!isSubagent && options.interactive !== false) {
        const codexPlan = optionalInject(CodexPlanService);
        if (codexPlan !== undefined) {
          useSetup(() => {
            if (trackSetupDependency(() => codexPlan.mode.value) === "plan") {
              useRequestUserInputTool();
            }
          });
        }
      }
      if (options.multiAgent) {
        useServices([CodexMultiAgentService]);
        useCodexMultiAgentIdleHook();
        useCodexMultiAgentBatchMessagesHook();
        useSpawnAgentTool();
        useCodexSendMessageTool();
        useFollowupTaskTool();
        useCodexWaitAgentTool();
        useInterruptAgentTool();
        useCodexListAgentsTool();
      }
      useMcp();
      useExecutorTargets({ id: "@harness/codex-coding-agent/executor", revision: "v1" }, () => {
        useServices([CodexWorkspaceTools]);
        useExecCommandTool();
        useWriteStdinTool();
        if (options.viewImage !== false) useViewImageTool();
        if (options.codeMode && optionalInject(TransportClient)) useApplyPatchTool();
        if (options.codeMode) {
          useCodexCodeModeServices({
            mode: options.codeMode === true ? "code-mode" : options.codeMode,
            directOnlyTools: ["request_user_input"],
            isDeferredTool: (tool) => tool.name.startsWith("mcp__"),
          });
          useCodexExecTool();
          useCodexWaitTool();
          useCodexToolSearchTool();
          useCodexCodeModeToolExecuteHook();
          useCodexCodeModePrepareMessagesHook();
        }
      });
    }
  }
}

export function createCodexCodingAgentPreset(
  options: CodexCodingAgentOptions = {},
): CodexCodingAgentPreset {
  return CodexCodingAgentPreset.create({
    id: brand<AgentPresetId>("codex"),
    options,
  });
}

export default createCodexCodingAgentPreset({
  defaultModeRequestUserInput: true,
  multiAgent: true,
});
