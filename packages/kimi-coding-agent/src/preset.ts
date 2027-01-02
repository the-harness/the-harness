import { type AgentPresetIcon } from "@harness/agent-preset";
import { BaseAgentPreset } from "@harness/base-agent-preset";
import { z } from "zod";
import type { AgentPresetId } from "@harness/agent-preset/types";
import { brand } from "@harness/brand";
import { useCompactionNotice } from "@harness/compaction-notice/setups";
import { ContextInjectionService } from "@harness/context-injection";
import {
  useContextInjectionSeedHook,
  useContextInjectionUpdateHook,
} from "@harness/context-injection/setups";
import { Context } from "@harness/context";
import { ContextSizeService } from "@harness/context-size";
import { useContextSize } from "@harness/context-size/setups";
import { CwdService } from "@harness/cwd";
import { createDescriptor, CurrentScope, inject, optionalInject, useServices } from "@harness/di";
import { KimiCompactionService, KimiModelInput, KimiWireJournal } from "@harness/kimi-compaction";
import { ModelInput } from "@harness/model-input";
import {
  useKimiCompactionHandleErrorHook,
  useKimiCompactionHandleOutputHook,
  useKimiCompactSlashCommand,
} from "@harness/kimi-compaction/setups";
import { KimiGoalService } from "@harness/kimi-goal";
import {
  useCreateGoalTool,
  useGetGoalTool,
  useKimiGoalHandleOutputHook,
  useKimiGoalIdleHook,
  useKimiGoalPrepareMessagesHook,
  useKimiGoalRpc,
  useKimiGoalSlashCommand,
  useKimiGoalStateSync,
  useKimiGoalTurnWatch,
  useSetGoalBudgetTool,
  useUpdateGoalTool,
} from "@harness/kimi-goal/setups";
import { KimiPlanService } from "@harness/kimi-plan";
import {
  useExitPlanModeTool,
  useKimiPlanPrepareMessagesHook,
  useKimiPlanRpc,
  useKimiPlanSlashCommand,
  useKimiPlanStateSync,
  useKimiPlanToolExecuteHook,
} from "@harness/kimi-plan/setups";
import { KimiPromptService } from "@harness/kimi-prompt";
import {
  useKimiProjectSkillsRoots,
  useKimiPromptRemindersHook,
  useKimiSystemPromptSource,
  useKimiUserSkillsRoot,
} from "@harness/kimi-prompt/setups";
import {
  isToolAllowedForProfile,
  KimiSubagentMetaField,
  KimiSubagentService,
  type KimiAgentProfile,
  type KimiSubagentServiceOptions,
} from "@harness/kimi-subagent";
import {
  useAgentTool,
  useKimiSubagentBackgroundTaskNotice,
  useKimiSubagentExternalHooks,
  useKimiSubagentModelsReminder,
  useKimiSubagentPluginProfiles,
  useKimiSubagentRpc,
  useKimiSubagentStateSync,
  useKimiSubagentTasksCommand,
} from "@harness/kimi-subagent/setups";
import { KimiSwarmService } from "@harness/kimi-swarm";
import {
  useAgentSwarmTool,
  useKimiSwarmAutoExitWatch,
  useKimiSwarmPrepareMessagesHook,
  useKimiSwarmRpc,
  useKimiSwarmSlashCommand,
  useKimiSwarmStateSync,
  useKimiSwarmToolExecuteHook,
} from "@harness/kimi-swarm/setups";
import { KimiTodoService } from "@harness/kimi-todo";
import { KimiTaskRegistry } from "@harness/kimi-tools";
import {
  useAskUserQuestionTool,
  useBashTool,
  useEditTool,
  useFetchUrlTool,
  useGlobTool,
  useGrepTool,
  useKimiSkillReminderHook,
  useKimiTaskNotifications,
  useKimiToolResults,
  useReadMediaFileTool,
  useReadTool,
  useSkillTool,
  useTaskListTool,
  useTaskOutputTool,
  useTaskStopTool,
  useTodoListTool,
  useWebSearchTool,
  useWriteTool,
} from "@harness/kimi-tools/setups";
import { KimiTowerService } from "@harness/kimi-tower";
import {
  useKimiTowerBeforeSubagentRunHook,
  useKimiTowerMainTools,
  useKimiTowerPrepareMessagesHook,
  useKimiTowerRpc,
  useKimiTowerSetupSubagentHook,
  useKimiTowerSlashCommand,
  useKimiTowerStateSync,
  useKimiTowerSwarmMutualExclusion,
  useKimiTowerToolExecuteHook,
  useKimiTowerWorkerProfile,
} from "@harness/kimi-tower/setups";
import { useMcp } from "@harness/mcp/setups";
import { SessionDigestService, SessionDigestStore } from "@harness/session-digest";
import { SessionRuntimeManager } from "@harness/session-runtime";
import { SubagentService } from "@harness/subagent";
import {
  useToolCallBatchDedupHook,
  useToolCallCompaction,
  useToolCallDeclarationsHook,
  useToolCallExecuteHook,
} from "@harness/tool-call/setups";
import { variant } from "@harness/variants";

const kimiIcon: AgentPresetIcon = {
  src: `data:image/svg+xml,${encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 -5 86 86" fill="none"><defs><radialGradient id="face" cx="0" cy="0" r="1" gradientUnits="userSpaceOnUse" gradientTransform="translate(39.0212 33.8605) scale(37.9251)"><stop stop-color="#117DFB"/><stop offset="0.759254" stop-color="#449BFF"/><stop offset="1" stop-color="#77B6FF"/></radialGradient></defs><path d="M39.0212 0.955559C59.7126 0.955559 76.4864 17.7293 76.4864 38.4207C76.4864 59.1122 59.7126 75.8859 39.0212 75.8859C18.3298 75.8859 1.55603 59.1122 1.55603 38.4207C1.55603 17.7293 18.3298 0.955559 39.0212 0.955559Z" fill="url(#face)"/><path d="M34.5712 23.7412C34.2121 21.1267 36.0237 18.7184 38.6174 18.3622C41.2112 18.006 43.6049 19.8367 43.964 22.4512L45.0575 30.413C45.4166 33.0275 43.605 35.4358 41.0113 35.792C38.4176 36.1482 36.0238 34.3175 35.6647 31.703L34.5712 23.7412Z" fill="#fff"/><path d="M54.2805 21.2302C53.9394 18.7464 55.5552 16.473 57.8896 16.1524C60.224 15.8318 62.3929 17.5854 62.734 20.0692L63.7729 27.6328C64.114 30.1166 62.4982 32.3901 60.1638 32.7107C57.8294 33.0313 55.6605 31.2777 55.3193 28.7939L54.2805 21.2302Z" fill="#fff"/><rect y="47.8968" width="85.7647" height="28.0588" rx="3.11203" fill="#002E58"/><path d="M7.05884 56.5438L14.9362 61.0918C15.5845 61.4661 15.5845 62.4019 14.9362 62.7762L7.05884 67.3242" stroke="#fff" stroke-width="3.52941" stroke-linecap="round"/><path d="M23.4706 68.3673H31.2507" stroke="#007CFF" stroke-width="3.52941" stroke-linecap="round"/><path d="M77.866 0C81.2604 0 84.0122 2.75178 84.0122 6.14626C84.0122 9.54074 81.2604 12.2925 77.866 12.2925H72.4428C72.0434 12.2925 71.7197 11.9688 71.7197 11.5694V6.14626C71.7197 2.75178 74.4715 0 77.866 0Z" fill="#1783FF"/></svg>',
  )}`,
};

export interface KimiCodingAgentOptions {
  readonly productName?: string;
  readonly systemPrompt?: string;
  readonly appendSystemPrompt?: string;
  readonly subagent?: KimiSubagentServiceOptions;
}

export interface KimiPresetSetupOptions {
  readonly registerTools?: boolean;
}

@variant("core:kimi-coding-agent:preset")
export class KimiCodingAgentPreset extends BaseAgentPreset.withFields({
  productName: z.string().optional(),
  systemPrompt: z.string().optional(),
  appendSystemPrompt: z.string().optional(),
  subagent: z
    .custom<KimiSubagentServiceOptions>((v) => typeof v === "object" && v !== null)
    .optional(),
}) {
  override get id(): AgentPresetId {
    return brand<AgentPresetId>("kimi-coding-agent");
  }

  override get name(): string {
    return "Kimi Code";
  }

  override get description(): string {
    return "Coding assistant aligned with Kimi Code CLI";
  }

  override get icon(): AgentPresetIcon {
    return kimiIcon;
  }

  override prepare(): void {
    super.prepare();
    useKimiUserSkillsRoot();
    useKimiProjectSkillsRoots();
    const sessionDigest = optionalInject(SessionDigestService);
    const subagentService = optionalInject(SubagentService);
    if (
      sessionDigest !== undefined &&
      subagentService !== undefined &&
      subagentService.parentId === undefined
    ) {
      useServices([
        createDescriptor(KimiSubagentService, this.subagent),
        KimiSwarmService,
        KimiTowerService,
        KimiGoalService,
      ]);
      useKimiSubagentTasksCommand();
      useKimiSubagentStateSync();
      useKimiSubagentRpc();
      useKimiSwarmSlashCommand();
      useKimiSwarmStateSync();
      useKimiSwarmRpc();
      useKimiTowerWorkerProfile();
      useKimiTowerSwarmMutualExclusion();
      useKimiTowerBeforeSubagentRunHook();
      useKimiTowerSetupSubagentHook();
      useKimiTowerSlashCommand();
      useKimiTowerStateSync();
      useKimiTowerRpc();
      useKimiGoalSlashCommand();
      useKimiGoalStateSync();
      useKimiGoalRpc();
    }
  }

  override setup(options: KimiPresetSetupOptions = {}): void {
    useContextSize();

    const subagentOrigin = optionalInject(SubagentService);
    const isSubagent = subagentOrigin?.parentId !== undefined;
    const sessionId = optionalInject(SessionDigestService)?.id ?? inject(CurrentScope).id;
    const parentSubagents = isSubagent
      ? optionalInject(SessionRuntimeManager)
          ?.scopeOf(subagentOrigin.parentId!)
          ?.getOptional(KimiSubagentService)
      : undefined;
    const subagentMeta = isSubagent
      ? optionalInject(SessionDigestStore)?.digests.get(sessionId)?.get(KimiSubagentMetaField)
      : undefined;
    const profile: KimiAgentProfile | undefined =
      subagentMeta !== undefined
        ? parentSubagents?.profiles.get(subagentMeta.profileName)
        : undefined;

    if (subagentMeta?.cwdOverride !== undefined) {
      useServices([createDescriptor(CwdService, subagentMeta.cwdOverride)]);
    }
    useServices([
      Context,
      ContextSizeService,
      KimiWireJournal,
      createDescriptor(KimiCompactionService),
      [ModelInput, KimiModelInput],
    ]);
    super.setup();
    const cwdService = inject(CwdService);

    const subagents = optionalInject(KimiSubagentService);
    const swarm = optionalInject(KimiSwarmService);
    const tower = optionalInject(KimiTowerService);
    const goal = optionalInject(KimiGoalService);
    if (
      !isSubagent &&
      optionalInject(SessionDigestService) !== undefined &&
      subagentOrigin !== undefined
    ) {
      useServices([KimiPlanService]);
      useKimiPlanSlashCommand();
      useKimiPlanStateSync();
      useKimiPlanRpc();
    }
    const plan = optionalInject(KimiPlanService);
    if (!isSubagent && subagents !== undefined) {
      useKimiSubagentPluginProfiles();
      useKimiSubagentExternalHooks();
    }

    useToolCallDeclarationsHook();
    useToolCallBatchDedupHook();
    useToolCallExecuteHook();
    useToolCallCompaction();
    useServices([KimiTaskRegistry, KimiTodoService]);
    const allowTool = (name: string): boolean =>
      profile === undefined || isToolAllowedForProfile(profile, name);

    if (options.registerTools !== false) {
      useKimiToolResults();
      if (allowTool("Read")) useReadTool();
      if (allowTool("Write")) useWriteTool();
      if (allowTool("Edit")) useEditTool();
      if (allowTool("Grep")) useGrepTool();
      if (allowTool("Glob")) useGlobTool();
      if (allowTool("Bash")) useBashTool();
      useKimiTaskNotifications();
      if (allowTool("TaskList")) useTaskListTool();
      if (allowTool("TaskOutput")) useTaskOutputTool();
      if (allowTool("TaskStop")) useTaskStopTool();
      if (allowTool("ReadMediaFile")) useReadMediaFileTool();
      if (allowTool("TodoList")) useTodoListTool();
      if (allowTool("Skill")) {
        useKimiSkillReminderHook();
        useSkillTool();
      }
      if (allowTool("WebSearch")) useWebSearchTool();
      if (allowTool("FetchURL")) useFetchUrlTool();
      if (allowTool("AskUserQuestion")) useAskUserQuestionTool();
      if (!isSubagent && subagents !== undefined) useAgentTool();
      if (!isSubagent && swarm !== undefined) useAgentSwarmTool();
      if (allowTool("mcp__*")) useMcp();
    }
    if (!isSubagent && swarm !== undefined) {
      useKimiSwarmPrepareMessagesHook();
      useKimiSwarmToolExecuteHook();
      useKimiSwarmAutoExitWatch();
    }
    if (!isSubagent && tower !== undefined) {
      if (options.registerTools !== false) useKimiTowerMainTools();
      useKimiTowerPrepareMessagesHook();
      useKimiTowerToolExecuteHook();
    }
    if (!isSubagent && goal !== undefined) {
      if (options.registerTools !== false) {
        useCreateGoalTool();
        useGetGoalTool();
        useUpdateGoalTool();
        useSetGoalBudgetTool();
      }
      useKimiGoalTurnWatch();
      useKimiGoalIdleHook();
      useKimiGoalPrepareMessagesHook();
      useKimiGoalHandleOutputHook();
    }
    if (!isSubagent && plan !== undefined) {
      if (options.registerTools !== false) useExitPlanModeTool();
      useKimiPlanPrepareMessagesHook();
      useKimiPlanToolExecuteHook();
    }
    if (isSubagent && profile !== undefined && parentSubagents !== undefined) {
      parentSubagents.setupSubagent({
        scope: inject(CurrentScope),
        agentId: subagentOrigin.name ?? sessionId,
        profile,
        cwd: cwdService.cwd,
      });
    }

    useCompactionNotice();
    useServices([
      ContextInjectionService,
      createDescriptor(KimiPromptService, {
        productName: this.productName,
        systemPrompt: this.systemPrompt,
        appendSystemPrompt: this.appendSystemPrompt,
        isSubagent,
        profile,
        allowTool,
      }),
    ]);
    useKimiCompactionHandleOutputHook();
    useKimiCompactionHandleErrorHook();
    useKimiCompactSlashCommand();

    useContextInjectionSeedHook();
    useContextInjectionUpdateHook();
    useKimiSystemPromptSource();
    if (!isSubagent && subagents !== undefined) {
      useKimiSubagentModelsReminder();
    }
    if (isSubagent) {
      useKimiSubagentBackgroundTaskNotice();
    }
    useKimiPromptRemindersHook();
  }
}

export default KimiCodingAgentPreset;
