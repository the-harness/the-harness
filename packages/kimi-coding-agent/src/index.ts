import { homedir } from "node:os";
import { join } from "node:path";
import { AgentLoop, SupplementaryField } from "@harness/agent-loop";
import { AgentPreset, AgentPresetRegistry } from "@harness/agent-preset";
import { Context } from "@harness/context";
import { useContextInjection } from "@harness/context-injection";
import { useContextSize } from "@harness/context-size";
import { CwdService } from "@harness/cwd";
import { createDescriptor, inject, optionalInject, useServices } from "@harness/di";
import {
  KimiCompactionService,
  KimiWireJournal,
  useKimiCompaction,
} from "@harness/kimi-compaction";
import { KimiGoalService, useKimiGoal } from "@harness/kimi-goal";
import {
  KimiSubagentService,
  useAgentTool,
  useKimiSubagent,
  type KimiSubagentServiceOptions,
} from "@harness/kimi-subagent";
import { KimiSwarmService, useAgentSwarmTool, useKimiSwarm } from "@harness/kimi-swarm";
import { KimiTowerService, useKimiTower } from "@harness/kimi-tower";
import { useKimiTools } from "@harness/kimi-tools";
import { KimiTodoService } from "@harness/kimi-todo";
import {
  MessageMeta,
  SystemMessage,
  TextBlock,
  type Message,
} from "@harness/llm";
import { useMcp } from "@harness/mcp";
import { ProjectSkillSource, SkillsService, UserSkillSource } from "@harness/skills";
import { BuiltinSlashCommand, SlashCommandRegistry } from "@harness/slash-commands";
import { ToolCallService, useToolCall, useToolCallCompaction } from "@harness/tool-call";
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

@variant("core:kimi-coding-agent:preset")
export class KimiCodingAgentPreset extends AgentPreset {
  declare readonly productName?: string;
  declare readonly systemPrompt?: string;
  declare readonly appendSystemPrompt?: string;
  declare readonly subagent?: KimiSubagentServiceOptions;

  override prepare(): void {
    const skills = optionalInject(SkillsService);
    if (skills !== undefined) registerKimiSkillRoots(skills);
  }

  override setup(options?: KimiPresetSetupOptions): void {
    setupKimiCodingAgent(this, options);
  }
}

export function useKimiCodingAgentPreset(options: KimiCodingAgentOptions = {}): void {
  inject(AgentPresetRegistry).usePreset(
    KimiCodingAgentPreset.create({
      id: "kimi-coding-agent",
      name: "Kimi Code",
      description: "Coding assistant aligned with Kimi Code CLI",
      icon: kimiIcon,
      productName: options.productName,
      systemPrompt: options.systemPrompt,
      appendSystemPrompt: options.appendSystemPrompt,
      subagent: options.subagent,
    }),
  );
}

function registerKimiSkillRoots(skills: SkillsService): void {
  const brandHome = join(homedir(), KIMI_BRAND_HOME);
  skills.hooks.roots.use(
    (_, next) => [{ directory: join(brandHome, "skills"), source: UserSkillSource.create() }, ...next()],
    { after: skills.anchors.user },
  );
  skills.hooks.roots.use(
    (targetCwd, next) => {
      const targetProjectRoot = findProjectRoot(targetCwd);
      return [
        { directory: join(targetProjectRoot, ".agents", "skills"), source: ProjectSkillSource.create() },
        {
          directory: join(targetProjectRoot, KIMI_BRAND_HOME, "skills"),
          source: ProjectSkillSource.create(),
        },
        ...next(),
      ];
    },
    { after: skills.anchors.project },
  );
}

function setupKimiCodingAgent(
  preset: KimiCodingAgentPreset,
  options: KimiPresetSetupOptions = {},
): void {
  useContextSize();
  const context = inject(Context);
  const loop = inject(AgentLoop);
  const cwdService = inject(CwdService);
  const skills = inject(SkillsService);
  const toolCall = inject(ToolCallService);
  const brandHome = join(homedir(), KIMI_BRAND_HOME);

  const subagents = optionalInject(KimiSubagentService);
  const swarm = optionalInject(KimiSwarmService);
  const tower = optionalInject(KimiTowerService);
  const goal = optionalInject(KimiGoalService);
  const shell = getShellInfo();
  if (subagents !== undefined) {
    useKimiSubagent({
      ...preset.subagent,
      renderSystemPrompt:
        preset.subagent?.renderSystemPrompt ??
        ((subCtx) =>
          renderKimiSystemPrompt({
            productName: preset.productName,
            cwd: subCtx.cwd,
            osKind: getOsKind(),
            shellName: shell.name,
            shellPath: shell.path,
            cwdListing: listDirectory(subCtx.cwd, true),
            agentsMd: loadAgentsMd(subCtx.cwd, brandHome),
            skills: renderSkillListing(skills.discover(subCtx.cwd), {
              roots: skills.roots(subCtx.cwd).map((root) => root.directory),
            }),
            roleAdditional: subCtx.roleAdditional,
            readOnly: subCtx.readOnly,
            skillActive: subCtx.skillActive,
            todoListActive: subCtx.todoListActive,
          })),
    });
  }

  useToolCall();
  useToolCallCompaction();
  if (options.registerTools !== false) {
    useKimiTools();
    if (subagents !== undefined) useAgentTool();
    if (swarm !== undefined) useAgentSwarmTool();
    useMcp();
  }
  if (swarm !== undefined) useKimiSwarm();
  if (tower !== undefined) useKimiTower();
  if (goal !== undefined) useKimiGoal();
  useServices([KimiWireJournal, createDescriptor(KimiCompactionService)]);
  useKimiCompaction();
  const compaction = inject(KimiCompactionService);
  const slashCommands = optionalInject(SlashCommandRegistry);
  if (slashCommands !== undefined) {
    const compactCommand = Object.assign(new BuiltinSlashCommand(), {
      name: "compact",
      description: "Compact conversation history",
      execute: () => {
        void compaction.compact(undefined, { reason: "manual" });
      },
    });
    slashCommands.hooks.collect.use((list, next) => [...next(list), compactCommand]);
  }

  const todo = optionalInject(KimiTodoService);
  const buildPrompt = (): string => {
    const shell = getShellInfo();
    return renderKimiSystemPrompt({
      productName: preset.productName,
      customSystemPrompt: preset.systemPrompt,
      appendSystemPrompt: preset.appendSystemPrompt,
      cwd: cwdService.cwd,
      osKind: getOsKind(),
      shellName: shell.name,
      shellPath: shell.path,
      cwdListing: listDirectory(cwdService.cwd, true),
      agentsMd: loadAgentsMd(cwdService.cwd, brandHome),
      skills: renderSkillListing(skills.discover(), {
        roots: skills.roots().map((root) => root.directory),
      }),
      skillActive: toolCall.tools.some((tool) => tool.name === "Skill"),
      todoListActive: todo !== undefined,
    });
  };

  useContextInjection().useSource(PROMPT_SECTION_ID, () => promptMessage(buildPrompt()));

  let lastDate: string | undefined;

  loop.hooks.transformContext.use(async (input, next) => {
    const payload = await next(input);
    const messages = [...payload.messages];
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

    if (injected.length === 0) return payload;
    context.pending.push(...injected);
    messages.push(...injected);
    return { ...payload, messages };
  });
}

function promptMessage(text: string): SystemMessage {
  return SystemMessage.create({
    sectionId: PROMPT_SECTION_ID,
    content: [TextBlock.create({ text })],
    meta: new MessageMeta().set(SupplementaryField, true),
  });
}
