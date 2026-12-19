import { homedir } from "node:os";
import { join } from "node:path";
import { AgentLoop } from "@harness/agent-loop";
import { AgentPreset } from "@harness/agent-preset";
import type { AgentPresetId } from "@harness/agent-preset/types";
import { brand } from "@harness/brand";
import { useCompactionNotice } from "@harness/compaction-notice/setups";
import { Context } from "@harness/context";
import { ContextInjectionService } from "@harness/context-injection";
import { useContextInjectionSeedHook, useContextInjectionUpdateHook } from "@harness/context-injection/setups";
import { useContextSize } from "@harness/context-size/setups";
import { CwdService } from "@harness/cwd";
import { createDescriptor, CurrentScope, inject, optionalInject, useServices } from "@harness/di";
import {
  KimiCompactionService,
  KimiWireJournal,
} from "@harness/kimi-compaction";
import {
  useKimiCompactionConstructMessagesHook,
  useKimiCompactionHandleErrorHook,
  useKimiCompactionHandleOutputHook,
} from "@harness/kimi-compaction/setups";
import { KimiGoalService } from "@harness/kimi-goal";
import {
  useCreateGoalTool,
  useGetGoalTool,
  useKimiGoalAgentHooks,
  useKimiGoalRpc,
  useKimiGoalSlashCommand,
  useKimiGoalStateSync,
  useSetGoalBudgetTool,
  useUpdateGoalTool,
} from "@harness/kimi-goal/setups";
import { KimiPlanService } from "@harness/kimi-plan";
import {
  useExitPlanModeTool,
  useKimiPlanAgentHooks,
  useKimiPlanRpc,
  useKimiPlanSlashCommand,
  useKimiPlanStateSync,
} from "@harness/kimi-plan/setups";
import {
  isToolAllowedForProfile,
  KimiSubagentMetaField,
  KimiSubagentService,
  SUBAGENT_BACKGROUND_TASK_NOTICE,
  type KimiAgentProfile,
  type KimiSubagentServiceOptions,
} from "@harness/kimi-subagent";
import {
  useAgentTool,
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
  useKimiSwarmAgentHooks,
  useKimiSwarmRpc,
  useKimiSwarmSlashCommand,
  useKimiSwarmStateSync,
} from "@harness/kimi-swarm/setups";
import { KimiTowerService } from "@harness/kimi-tower";
import {
  useKimiTowerAgentHooks,
  useKimiTowerBeforeSubagentRunHook,
  useKimiTowerRpc,
  useKimiTowerSetupSubagentHook,
  useKimiTowerSlashCommand,
  useKimiTowerStateSync,
  useKimiTowerSwarmMutualExclusion,
  useKimiTowerWorkerProfile,
} from "@harness/kimi-tower/setups";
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
  useWaitForTool,
  useWebSearchTool,
  useWriteTool,
} from "@harness/kimi-tools/setups";
import { KimiTodoService } from "@harness/kimi-todo";
import {
  SystemMessage,
  TextBlock,
  UserMessage,
  type Message,
} from "@harness/llm";
import { useMcp } from "@harness/mcp/setups";
import { SessionDigestService, SessionDigestStore } from "@harness/session-digest";
import { SessionManager } from "@harness/session-manager";
import { ProjectSkillSource, SkillsService, UserSkillSource } from "@harness/skills";
import { BuiltinSlashCommand, SlashCommandRegistry } from "@harness/slash-commands";
import { SubagentService } from "@harness/subagent";
import { ToolCallService } from "@harness/tool-call";
import {
  useToolCallBatchDedupHook,
  useToolCallCompaction,
  useToolCallDeclarationsHook,
  useToolCallExecuteHook,
} from "@harness/tool-call/setups";
import { variant } from "@harness/variants";
import { kimiIcon } from "./icon.ts";
import {
  findProjectRoot,
  getOsKind,
  getShellInfo,
  KIMI_BRAND_HOME,
  listDirectory,
  loadAgentsMd,
  renderSkillListing,
} from "./promptContext.ts";
import { dateChangedReminder, dateReminder, todoStaleReminder } from "./reminders.ts";
import { renderKimiSystemPrompt } from "./systemPrompt.ts";

export interface KimiCodingAgentOptions {
  readonly productName?: string;
  readonly systemPrompt?: string;
  readonly appendSystemPrompt?: string;
  readonly subagent?: KimiSubagentServiceOptions;
}

export interface KimiPresetSetupOptions {
  readonly registerTools?: boolean;
}

const PROMPT_SECTION_ID = "kimi-coding-agent:prompt";
const SUBAGENT_NOTICE_SECTION_ID = "kimi-subagent:background-task-notice";

@variant("core:kimi-coding-agent:preset")
export class KimiCodingAgentPreset extends AgentPreset {
  declare readonly productName?: string;
  declare readonly systemPrompt?: string;
  declare readonly appendSystemPrompt?: string;
  declare readonly subagent?: KimiSubagentServiceOptions;

  override prepare(): void {
    const skills = optionalInject(SkillsService);
    if (skills !== undefined) registerKimiSkillRoots(skills);
    const sessionDigest = optionalInject(SessionDigestService);
    const subagentService = optionalInject(SubagentService);
    if (sessionDigest !== undefined && subagentService !== undefined && subagentService.parentId === undefined) {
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

  override setup(options?: KimiPresetSetupOptions): void {
    setupKimiCodingAgent(this, options);
  }
}

export function createKimiCodingAgentPreset(
  options: KimiCodingAgentOptions = {},
): KimiCodingAgentPreset {
  return KimiCodingAgentPreset.create({
    id: brand<AgentPresetId>("kimi-coding-agent"),
    name: "Kimi Code",
    description: "Coding assistant aligned with Kimi Code CLI",
    icon: kimiIcon,
    productName: options.productName,
    systemPrompt: options.systemPrompt,
    appendSystemPrompt: options.appendSystemPrompt,
    subagent: options.subagent,
  });
}

function registerKimiSkillRoots(skills: SkillsService): void {
  const brandHome = join(homedir(), KIMI_BRAND_HOME);
  skills.hooks.roots.use((_, next) => [
    { directory: join(brandHome, "skills"), source: UserSkillSource.create() },
    ...next(),
  ]);
  skills.hooks.roots.use((targetCwd, next) => {
    const targetProjectRoot = findProjectRoot(targetCwd);
    return [
      { directory: join(targetProjectRoot, ".agents", "skills"), source: ProjectSkillSource.create() },
      {
        directory: join(targetProjectRoot, KIMI_BRAND_HOME, "skills"),
        source: ProjectSkillSource.create(),
      },
      ...next(),
    ];
  });
}

function setupKimiCodingAgent(
  preset: KimiCodingAgentPreset,
  options: KimiPresetSetupOptions = {},
): void {
  useContextSize();
  const context = inject(Context);
  const loop = inject(AgentLoop);
  const skills = inject(SkillsService);
  const toolCall = inject(ToolCallService);
  const brandHome = join(homedir(), KIMI_BRAND_HOME);

  const subagentOrigin = optionalInject(SubagentService);
  const isSubagent = subagentOrigin?.parentId !== undefined;
  const sessionId = optionalInject(SessionDigestService)?.id ?? inject(CurrentScope).id;
  const parentSubagents = isSubagent
    ? optionalInject(SessionManager)?.sessions.get(subagentOrigin.parentId!)?.scope.getOptional(KimiSubagentService)
    : undefined;
  const subagentMeta = isSubagent
    ? optionalInject(SessionDigestStore)?.digests.get(sessionId)?.get(KimiSubagentMetaField)
    : undefined;
  const profile: KimiAgentProfile | undefined =
    subagentMeta !== undefined ? parentSubagents?.profiles.get(subagentMeta.profileName) : undefined;

  if (subagentMeta?.cwdOverride !== undefined) {
    useServices([createDescriptor(CwdService, subagentMeta.cwdOverride)]);
  }
  const cwdService = inject(CwdService);

  const subagents = optionalInject(KimiSubagentService);
  const swarm = optionalInject(KimiSwarmService);
  const tower = optionalInject(KimiTowerService);
  const goal = optionalInject(KimiGoalService);
  if (!isSubagent && optionalInject(SessionDigestService) !== undefined && subagentOrigin !== undefined) {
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
    if (allowTool("WaitFor")) useWaitForTool();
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
  if (!isSubagent && swarm !== undefined) useKimiSwarmAgentHooks();
  if (!isSubagent && tower !== undefined) useKimiTowerAgentHooks();
  if (!isSubagent && goal !== undefined) {
    useCreateGoalTool();
    useGetGoalTool();
    useUpdateGoalTool();
    useSetGoalBudgetTool();
    useKimiGoalAgentHooks();
  }
  if (!isSubagent && plan !== undefined) {
    if (options.registerTools !== false) useExitPlanModeTool();
    useKimiPlanAgentHooks();
  }
  if (isSubagent && profile !== undefined && parentSubagents !== undefined) {
    parentSubagents.hooks.setupSubagent.run(
      {
        scope: inject(CurrentScope),
        agentId: subagentOrigin.name ?? sessionId,
        profile,
        cwd: cwdService.cwd,
      },
      () => {},
    );
  }
  useCompactionNotice();
  useServices([KimiWireJournal, createDescriptor(KimiCompactionService)]);
  useKimiCompactionHandleOutputHook();
  useKimiCompactionConstructMessagesHook();
  useKimiCompactionHandleErrorHook();
  const compaction = inject(KimiCompactionService);
  const slashCommands = optionalInject(SlashCommandRegistry);
  if (slashCommands !== undefined) {
    const compactCommand = Object.assign(new BuiltinSlashCommand(), {
      name: "compact",
      description: "Compact conversation history",
      execute: () => {
        void compaction.compact(undefined, { reason: "manual" }).catch(() => {});
      },
    });
    slashCommands.hooks.collect.use((list, next) => [...next(list), compactCommand]);
  }

  const todo = optionalInject(KimiTodoService);
  const buildPrompt = (): string => {
    const shell = getShellInfo();
    return renderKimiSystemPrompt({
      productName: preset.productName,
      customSystemPrompt: isSubagent ? undefined : preset.systemPrompt,
      appendSystemPrompt: isSubagent ? undefined : preset.appendSystemPrompt,
      cwd: cwdService.cwd,
      osKind: getOsKind(),
      shellName: shell.name,
      shellPath: shell.path,
      cwdListing: listDirectory(cwdService.cwd, true),
      agentsMd: loadAgentsMd(cwdService.cwd, brandHome),
      skills: renderSkillListing(skills.discover(), {
        roots: skills.roots().map((root) => root.directory),
      }),
      roleAdditional: profile?.roleInstructions,
      readOnly: profile?.readOnly,
      skillActive: toolCall.tools.some((tool) => tool.name === "Skill"),
      todoListActive: todo !== undefined && allowTool("TodoList"),
      planModeAvailable: !isSubagent && plan !== undefined,
    });
  };

  useServices([ContextInjectionService]);
  useContextInjectionSeedHook();
  useContextInjectionUpdateHook();
  inject(ContextInjectionService).useSource(PROMPT_SECTION_ID, () => promptMessage(buildPrompt()));
  if (!isSubagent && subagents !== undefined) {
    useKimiSubagentModelsReminder();
  }
  if (isSubagent && toolCall.tools.some((t) => t.name === "WaitFor")) {
    inject(ContextInjectionService).useSource(SUBAGENT_NOTICE_SECTION_ID, () =>
      UserMessage.create({
        content: [
          TextBlock.create({
            text: `<system-reminder>\n${SUBAGENT_BACKGROUND_TASK_NOTICE}\n</system-reminder>`,
          }),
        ],
        triggersStep: false,
      }),
    );
  }

  let lastDate: string | undefined;

  loop.hooks.prepareMessages.use((history, next) => {
    const messages = [...history, ...context.pending];
    const injected: Message[] = [];

    if (lastDate === undefined) {
      const reminder = dateReminder();
      lastDate = reminder.date;
      injected.push(reminder.message);
    } else {
      const reminder = dateChangedReminder();
      if (reminder.date !== lastDate) {
        lastDate = reminder.date;
        injected.push(reminder.message);
      }
    }

    if (todo !== undefined) {
      const reminder = todoStaleReminder(messages, {
        active: todo !== undefined,
        todos: () => todo.todos,
      });
      if (reminder !== undefined) injected.push(reminder);
    }

    if (injected.length > 0) {
      context.pending.push(...injected);
    }
    return next();
  });
}

function promptMessage(text: string): SystemMessage {
  return SystemMessage.create({
    sectionId: PROMPT_SECTION_ID,
    content: [TextBlock.create({ text })],
  });
}
