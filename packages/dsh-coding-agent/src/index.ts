import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { AgentLoop, SupplementaryField } from "@harness/agent-loop";
import { AgentPreset, AgentPresetRegistry } from "@harness/agent-preset";
import { Context } from "@harness/context";
import { useContextInjection } from "@harness/context-injection";
import { z } from "zod";
import { useContextSize } from "@harness/context-size";
import { CwdService } from "@harness/cwd";
import { inject, optionalInject, useServices } from "@harness/di";
import { DshCompactionService, useDshCompaction } from "@harness/dsh-compaction";
import {
  DEFAULT_BLOCKED_AFTER_ROUNDS,
  useDshGoal,
} from "@harness/dsh-goal";
import { DshPlanService, useDshPlan } from "@harness/dsh-plan";
import {
  DEFAULT_MAX_ACTIVE_SUBAGENTS,
  DshSubagentService,
  isDshSubagent,
  useDshSubagent,
} from "@harness/dsh-subagent";
import { DshTeamService, useDshTeam } from "@harness/dsh-team";
import {
  DshFileObservationService,
  DshJobsService,
  DshSpillService,
  DshTodoService,
  useDshTools,
} from "@harness/dsh-tools";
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
import { useMcp } from "@harness/mcp";
import { ModelSelectionService } from "@harness/model-selection";
import { SkillsService } from "@harness/skills";
import { ToolCallService, useToolCall, useToolCallCompaction } from "@harness/tool-call";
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

export function useDshCodingAgentPreset(options: DshCodingAgentOptions = {}): void {
  inject(AgentPresetRegistry).usePreset(
    DshCodingAgentPreset.create({
      id: "dsh",
      name: "DSH",
      description: "DeepSeek Harness normal mode with subagent, team, plan, and goal",
      icon: dshIcon,
      options,
    }),
  );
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
    DshTodoService,
    DshCompactionService,
  ]);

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

  useToolCall();
  useToolCallCompaction();
  if (options.registerTools !== false) {
    useDshTools();
    useDshSubagent({
      maxDepth: options.maxSubagentDepth,
      maxActiveSubagents: options.maxActiveSubagents,
    });
    useDshTeam({ defaultEnabled: options.agentTeam });
    useDshPlan();
    useDshGoal({
      defaultMaxRounds: options.maxGoalRounds,
      blockedAfterConsecutiveRounds: options.blockedAfterConsecutiveRounds,
    });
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
    const sel = modelSelection.current;
    const activeTools = new Set(toolCall.tools.map((t) => t.name));
    return buildDshSystemPromptSections({
      model: sel.model || "unknown",
      provider: sel.provider || "unknown",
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

  // Nested AGENTS.md / CLAUDE.md discovery on file touch
  fileObs.hooks.fileTouch.use((event, next) => {
    next(event);
    const newly = discoverAgentInstructions(
      cwdService.cwd,
      seenInstructionDigests,
      dirname(event.path),
    );
    if (newly.length > 0) {
      context.pending.push(supplementaryUserMessage(renderAgentInstructionsReminder(newly)));
    }
  });

  // Consecutive repeat tool call reminder
  loop.hooks.handleOutput.use(async (input, next) => {
    await next(input);
    for (const block of input.response.message.content) {
      if (block instanceof ToolCallBlock) {
        const reminder = repeatTracker.record(block.name, block.arguments);
        if (reminder) {
          context.pending.push(
            supplementaryUserMessage(`<system-reminder>\n${reminder}\n</system-reminder>`),
          );
        }
      }
    }
  });

  const injection = useContextInjection();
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

  // Initial batch seeding
  context.hooks.batch.use((messages, next) => {
    if (context.batchCount > 0) return next(messages);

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

  // Per-step dynamic context updates, skill invocation, and time context
  loop.hooks.transformContext.use(async (input, next) => {
    turnCounter += 1;

    const preInjected: Message[] = [];
    const currentSections = readSections();
    if (compaction.consumeSystemRebuild()) {
      committedSections = new Map(currentSections.map((s) => [s.name, s]));
      const sysMsg = SystemMessage.create({
        content: [TextBlock.create({ text: renderDshSystemPrompt(currentSections) })],
      });
      context.pending.push(sysMsg);
      preInjected.push(sysMsg);
    } else {
      const delta = computeSystemPromptDelta(committedSections, currentSections);
      if (delta !== undefined) {
        committedSections = new Map(currentSections.map((s) => [s.name, s]));
        const sysMsg = SystemMessage.create({ content: [TextBlock.create({ text: delta })] });
        context.pending.push(sysMsg);
        preInjected.push(sysMsg);
      }
    }

    const discoveredSkills = skills.discover();

    const timeNote = timeTracker.sample(turnCounter);
    if (timeNote !== undefined) {
      const timeMsg = supplementaryUserMessage(`<system-reminder>\n${timeNote}\n</system-reminder>`);
      context.pending.push(timeMsg);
      preInjected.push(timeMsg);
    }

    const payload = await next(input);
    const postInjected: Message[] = [...preInjected];
    for (const msg of payload.messages) {
      if (
        msg instanceof UserMessage &&
        !msg.meta.get(SupplementaryField) &&
        !msg.meta.get(ProcessedSkillMsgField)
      ) {
        msg.meta.set(ProcessedSkillMsgField, true);
        const text = extractText(msg.content);
        for (const skillContent of extractInlineSkillInvocations(text, discoveredSkills)) {
          const injected = supplementaryUserMessage(skillContent);
          context.pending.push(injected);
          postInjected.push(injected);
        }
      }
    }

    return postInjected.length > 0
      ? { ...payload, messages: [...payload.messages, ...postInjected] }
      : payload;
  });

  useDshCompaction({
    systemPrompt: () => renderDshSystemPrompt(readSections()),
  });
}
