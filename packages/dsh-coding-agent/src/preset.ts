import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { AgentLoop, SupplementaryField } from "@harness/agent-loop";
import { AgentPreset } from "@harness/agent-preset";
import type { AgentPresetId } from "@harness/agent-preset/types";
import { brand } from "@harness/brand";
import { Context } from "@harness/context";
import { ContextInjectionService } from "@harness/context-injection";
import {
  useContextInjectionSeedHook,
  useContextInjectionUpdateHook,
} from "@harness/context-injection/setups";
import { z } from "zod";
import { useContextSize } from "@harness/context-size/setups";
import { CwdService } from "@harness/cwd";
import { createDescriptor, inject, optionalInject, useServices } from "@harness/di";
import { DshCompactionService } from "@harness/dsh-compaction";
import {
  useDshCompactSlashCommand,
  useDshCompactionConstructMessagesHook,
  useDshCompactionHandleErrorHook,
} from "@harness/dsh-compaction/setups";
import { DEFAULT_BLOCKED_AFTER_ROUNDS, DshGoalService } from "@harness/dsh-goal";
import {
  useCreateGoalTool,
  useDshGoalRoundDriver,
  useDshGoalSlashCommand,
  useGetGoalTool,
  useUpdateGoalTool,
} from "@harness/dsh-goal/setups";
import { DshPlanService } from "@harness/dsh-plan";
import { useDshPlanRpc, useDshPlanSlashCommand, useDshPlanStateSync, useExitPlanModeTool } from "@harness/dsh-plan/setups";
import {
  DEFAULT_MAX_ACTIVE_SUBAGENTS,
  DshSubagentService,
  isDshSubagent,
} from "@harness/dsh-subagent";
import {
  useDshSubagentBatchInputClearingHook,
  useDshSubagentBatchMessagesHook,
  useDshSubagentRunEndHook,
  useDshSubagentToolCallTrackingHook,
  useListAgentsTool,
  useListSubagentModelsTool,
  useSendMessageTool,
  useSubagentForkTool,
  useSubagentTool,
  useWaitAgentTool,
} from "@harness/dsh-subagent/setups";
import { DshTeamService } from "@harness/dsh-team";
import {
  useDshTeamContextHook,
  useDshTeamSlashCommand,
  useTeamTaskCreateTool,
  useTeamTaskGetTool,
  useTeamTaskListTool,
  useTeamTaskUpdateTool,
} from "@harness/dsh-team/setups";
import {
  DshFileObservationService,
  DshJobsService,
  DshSpillService,
  DshTodoService,
} from "@harness/dsh-tools";
import {
  useEditFileTool,
  useReadFileTool,
  useReadImageTool,
  useWriteFileTool,
} from "@harness/dsh-file-observation/setups";
import { useJobKillTool, useJobListTool, useJobOutputTool } from "@harness/dsh-jobs/setups";
import { useDshTodoRunEndHook, useTodoWriteTool } from "@harness/dsh-todo/setups";
import {
  useAskUserQuestionTool,
  useBashTool,
  useGlobTool,
  useGrepTool,
  useSkillTool,
  useWebFetchTool,
  useWebSearchTool,
} from "@harness/dsh-tools/setups";
import { JobService } from "@harness/jobs";
import {
  extractText,
  MessageMeta,
  SystemMessage,
  TextBlock,
  ToolCallBlock,
  UserMessage,
  type Message,
} from "@harness/llm";
import { useMcp } from "@harness/mcp/setups";
import { ModelSelectionService } from "@harness/model-selection";
import { SkillsService } from "@harness/skills";
import { ToolCallService } from "@harness/tool-call";
import {
  useToolCallBatchDedupHook,
  useToolCallCompaction,
  useToolCallDeclarationsHook,
  useToolCallExecuteHook,
} from "@harness/tool-call/setups";
import { variant } from "@harness/variants";
import { dshIcon } from "./icon.ts";
import {
  discoverAgentInstructions,
  findProjectRoot,
  renderAgentInstructionsReminder,
} from "./instructions.ts";
import { DshRepeatToolTracker } from "./repeatToolReminder.ts";
import {
  buildRuntimeContextSections,
  renderRuntimeContextSnapshot,
  runtimeContextEqual,
  type DshApprovalPolicy,
  type DshSandboxMode,
  type RuntimeContextSection,
} from "./runtimeContext.ts";
import {
  extractInlineSkillInvocations,
  renderSkillCatalogMessage,
  skillCatalogSignature,
} from "./skills.ts";
import {
  buildDshSystemPromptSections,
  computeSystemPromptDelta,
  renderDshSystemPrompt,
  type DshPromptSection,
} from "./systemPrompt.ts";
import { DshTimeContextTracker } from "./timeContext.ts";

export interface DshCodingAgentOptions {
  readonly personaPrefix?: string;
  readonly personaSuffix?: string;
  readonly sandboxMode?: DshSandboxMode;
  readonly approvalPolicy?: DshApprovalPolicy;
  readonly agentTeam?: boolean;
  readonly registerTools?: boolean;
  readonly maxSubagentDepth?: number;
  readonly maxActiveSubagents?: number;
  readonly maxGoalRounds?: number;
  readonly blockedAfterConsecutiveRounds?: number;
}

const ProcessedSkillMsgField = MessageMeta.defineField(
  "core:dsh-coding-agent:processed-skill-msg",
  z.boolean(),
);

@variant("core:dsh-coding-agent:preset")
export class DshCodingAgentPreset extends AgentPreset {
  declare readonly options?: DshCodingAgentOptions;

  override setup(): void {
    setupDshCodingAgent(this.options ?? {});
  }
}

export function createDshCodingAgentPreset(
  options: DshCodingAgentOptions = {},
): DshCodingAgentPreset {
  return DshCodingAgentPreset.create({
    id: brand<AgentPresetId>("dsh"),
    name: "DSH",
    description: "DeepSeek Harness normal mode with subagent, team, plan, and goal",
    icon: dshIcon,
    options,
  });
}

function supplementaryUserMessage(text: string): UserMessage {
  const msg = UserMessage.create({ content: [TextBlock.create({ text })] });
  msg.meta.set(SupplementaryField, true);
  return msg;
}

function setupDshCodingAgent(options: DshCodingAgentOptions): void {
  useContextSize();
  const context = inject(Context);
  const loop = inject(AgentLoop);
  const cwdService = inject(CwdService);
  const skills = inject(SkillsService);
  const modelSelection = inject(ModelSelectionService);

  useServices([
    JobService,
    DshSpillService,
    DshJobsService,
    DshFileObservationService,
    DshCompactionService,
    DshTodoService,
    ContextInjectionService,
  ]);
  useDshTodoRunEndHook();

  const home = homedir();
  const dshHome = process.env.DSH_HOME || join(home, ".dsh");
  const agentsHome = process.env.AGENTS_HOME || join(home, ".agents");
  const projectRoot = findProjectRoot(cwdService.cwd);
  for (const root of [
    join(dshHome, "skills"),
    join(agentsHome, "skills"),
    join(projectRoot, ".dsh", "skills"),
    join(projectRoot, ".agents", "skills"),
  ]) {
    skills.useRoot(root);
  }

  useToolCallBatchDedupHook();
  useToolCallDeclarationsHook();
  useToolCallExecuteHook();
  useToolCallCompaction();
  if (options.registerTools !== false) {
    useBashTool();
    useJobOutputTool();
    useJobListTool();
    useJobKillTool();
    useReadFileTool();
    useWriteFileTool();
    useEditFileTool();
    useReadImageTool();
    useGlobTool();
    useGrepTool();
    useWebSearchTool();
    useWebFetchTool();
    useSkillTool();
    useTodoWriteTool();
    useAskUserQuestionTool();
    useServices([
      createDescriptor(DshSubagentService, {
        maxDepth: options.maxSubagentDepth,
        maxActiveSubagents: options.maxActiveSubagents,
      }),
      createDescriptor(DshTeamService, options.agentTeam ?? false),
      DshPlanService,
      createDescriptor(DshGoalService, {
        defaultMaxRounds: options.maxGoalRounds,
        blockedAfterConsecutiveRounds: options.blockedAfterConsecutiveRounds,
      }),
    ]);

    useDshSubagentToolCallTrackingHook();
    useDshSubagentBatchInputClearingHook();
    useDshSubagentRunEndHook();
    useDshSubagentBatchMessagesHook();
    useSubagentTool();
    useSubagentForkTool();
    useSendMessageTool();
    useListAgentsTool();
    useWaitAgentTool();
    useListSubagentModelsTool();

    useDshTeamContextHook();
    useDshTeamSlashCommand();
    useTeamTaskCreateTool();
    useTeamTaskListTool();
    useTeamTaskGetTool();
    useTeamTaskUpdateTool();

    useDshPlanSlashCommand();
    useDshPlanStateSync();
    useDshPlanRpc();
    useExitPlanModeTool();

    useDshGoalSlashCommand();
    useGetGoalTool();
    useCreateGoalTool();
    useUpdateGoalTool();
    useDshGoalRoundDriver();
    useMcp();
  }

  const toolCall = inject(ToolCallService);
  const fileObs = inject(DshFileObservationService);
  const compaction = inject(DshCompactionService);
  const plan = optionalInject(DshPlanService);
  const team = optionalInject(DshTeamService);
  const subagent = optionalInject(DshSubagentService);
  const isSubagent = isDshSubagent();

  const seenInstructionDigests = new Set<string>();
  const timeTracker = new DshTimeContextTracker();
  const repeatTracker = new DshRepeatToolTracker();

  let committedSections = new Map<string, DshPromptSection>();
  let turnCounter = 0;

  const readSections = (): readonly DshPromptSection[] => {
    const activeTools = new Set(toolCall.tools.map((t) => t.name));
    return buildDshSystemPromptSections({
      model: modelSelection.current || "unknown",
      provider: modelSelection.model?.provider || "unknown",
      personaPrefix: options.personaPrefix,
      personaSuffix: options.personaSuffix,
      activeTools,
      planEntered: plan?.entered.value ?? false,
      planActive: plan?.active.value ?? false,
      teamEnabled: team?.isEnabled ?? false,
      isSubagent,
      maxActiveSubagents: options.maxActiveSubagents ?? DEFAULT_MAX_ACTIVE_SUBAGENTS,
      blockedAfterConsecutiveRounds:
        options.blockedAfterConsecutiveRounds ?? DEFAULT_BLOCKED_AFTER_ROUNDS,
    });
  };

  const readRuntimeSections = (): readonly RuntimeContextSection[] =>
    buildRuntimeContextSections({
      cwd: cwdService.cwd,
      sandboxMode: options.sandboxMode ?? "danger-full-access",
      approvalPolicy: options.approvalPolicy ?? "ask",
      subagent,
      teamEnabled: team?.isEnabled ?? false,
    });

  const pendingTouchDirs = new Set<string>();
  fileObs.hooks.fileTouch.use((event, next) => {
    next(event);
    pendingTouchDirs.add(dirname(event.path));
  });

  loop.hooks.handleOutput.use(async (input, next) => {
    await next(input);
    for (const block of input.response.message.content) {
      if (block instanceof ToolCallBlock) {
        const reminder = repeatTracker.record(block.name, block.arguments);
        if (reminder) {
          context.pending.messages.push(
            supplementaryUserMessage(`<system-reminder>\n${reminder}\n</system-reminder>`),
          );
        }
      }
    }
  });

  useContextInjectionSeedHook();
  useContextInjectionUpdateHook();
  const injection = inject(ContextInjectionService);
  injection.useSource(
    "dsh:runtime-context",
    () => supplementaryUserMessage(renderRuntimeContextSnapshot(readRuntimeSections(), true)),
    {
      formatUpdate: () =>
        supplementaryUserMessage(renderRuntimeContextSnapshot(readRuntimeSections(), false)),
    },
  );
  injection.useSource(
    "dsh:skill-catalog",
    () => {
      const discovered = skills.discover();
      return discovered.length > 0
        ? supplementaryUserMessage(renderSkillCatalogMessage(discovered, false))
        : undefined;
    },
    {
      formatUpdate: () =>
        supplementaryUserMessage(renderSkillCatalogMessage(skills.discover(), true)),
      formatRemoval: () =>
        supplementaryUserMessage(renderSkillCatalogMessage([], true)),
    },
  );

  context.hooks.batch.use((messages, next) => {
    if (context.pending.index > 0) return next(messages);

    const sections = readSections();
    committedSections = new Map(sections.map((s) => [s.name, s]));
    const sysMsg = SystemMessage.create({
      content: [TextBlock.create({ text: renderDshSystemPrompt(sections) })],
    });

    const seeded: Message[] = [sysMsg];

    const instructions = discoverAgentInstructions(cwdService.cwd, seenInstructionDigests);
    if (instructions.length > 0) {
      seeded.push(supplementaryUserMessage(renderAgentInstructionsReminder(instructions)));
    }

    return next([...seeded, ...messages]);
  });

  loop.hooks.batchMessages.use((history, next) => {
    turnCounter += 1;

    if (pendingTouchDirs.size > 0) {
      const dirs = [...pendingTouchDirs];
      pendingTouchDirs.clear();
      for (const dir of dirs) {
        const newly = discoverAgentInstructions(cwdService.cwd, seenInstructionDigests, dir);
        if (newly.length > 0) {
          context.pending.messages.push(supplementaryUserMessage(renderAgentInstructionsReminder(newly)));
        }
      }
    }

    const currentSections = readSections();
    if (compaction.consumeSystemRebuild()) {
      committedSections = new Map(currentSections.map((s) => [s.name, s]));
      const sysMsg = SystemMessage.create({
        content: [TextBlock.create({ text: renderDshSystemPrompt(currentSections) })],
      });
      context.pending.messages.push(sysMsg);
    } else {
      const delta = computeSystemPromptDelta(committedSections, currentSections);
      if (delta !== undefined) {
        committedSections = new Map(currentSections.map((s) => [s.name, s]));
        const sysMsg = SystemMessage.create({ content: [TextBlock.create({ text: delta })] });
        context.pending.messages.push(sysMsg);
      }
    }

    const discoveredSkills = skills.discover();

    const timeNote = timeTracker.sample(turnCounter);
    if (timeNote !== undefined) {
      const timeMsg = supplementaryUserMessage(`<system-reminder>\n${timeNote}\n</system-reminder>`);
      context.pending.messages.push(timeMsg);
    }

    for (const msg of [...history, ...context.pending.messages]) {
      if (
        msg instanceof UserMessage &&
        !msg.meta.get(SupplementaryField) &&
        !msg.meta.get(ProcessedSkillMsgField)
      ) {
        msg.meta.set(ProcessedSkillMsgField, true);
        const text = extractText(msg.content);
        for (const skillContent of extractInlineSkillInvocations(text, discoveredSkills)) {
          context.pending.messages.push(supplementaryUserMessage(skillContent));
        }
      }
    }
    return next();
  });

  const compactionOptions = {
    systemPrompt: () => renderDshSystemPrompt(readSections()),
  };
  useDshCompactSlashCommand();
  useDshCompactionConstructMessagesHook(compactionOptions);
  useDshCompactionHandleErrorHook(compactionOptions);
}
