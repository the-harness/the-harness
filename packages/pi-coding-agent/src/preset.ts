import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { AgentLoop, SupplementaryField } from "@harness/agent-loop";
import { AgentPreset } from "@harness/agent-preset";
import type { AgentPresetId } from "@harness/agent-preset/types";
import { AgentsMdService } from "@harness/agents-md";
import { brand } from "@harness/brand";
import { z } from "zod";
import { Context } from "@harness/context";
import { useContextSize } from "@harness/context-size/setups";
import { CwdService } from "@harness/cwd";
import { inject } from "@harness/di";
import {
  DeveloperMessage,
  extractText,
  MessageMeta,
  snapshotSystemPrompt,
  SystemMessage,
  TextBlock,
  type Message,
} from "@harness/llm";
import { useMcp } from "@harness/mcp/setups";
import { ModelSelectionService } from "@harness/model-selection";
import { PiCompactionService } from "@harness/pi-compaction";
import {
  useCompactionConstructMessagesHook,
  useCompactionHandleErrorHook,
} from "@harness/pi-compaction/setups";
import {
  useBashTool,
  useEditTool,
  useFindTool,
  useGrepTool,
  useLsTool,
  useReadTool,
  useWriteTool,
} from "@harness/pi-tools/setups";
import { ProjectSkillSource, SkillsService, UserSkillSource } from "@harness/skills";
import { ToolCallService } from "@harness/tool-call";
import {
  useToolCallBatchDedupHook,
  useToolCallCompaction,
  useToolCallDeclarationsHook,
  useToolCallExecuteHook,
} from "@harness/tool-call/setups";
import { variant } from "@harness/variants";
import { piIcon } from "./icon.ts";
import {
  buildPiSystemPromptSections,
  PI_DEFAULT_PREAMBLE,
  PI_SYSTEM_PROMPT_SECTIONS,
} from "./systemPrompt.ts";

export interface PiCodingAgentOptions {
  readonly systemPrompt?: string;
  readonly appendSystemPrompt?: string;
}

type ReadPromptSections = () => Readonly<Record<string, string>>;
type PreparePiSystemPrompt = (messages: readonly Message[]) => readonly SystemMessage[];
interface PiPresetSetupOptions {
  readonly automaticPromptUpdates?: boolean;
  readonly registerTools?: boolean;
}
const presetSections = new Set<string>(PI_SYSTEM_PROMPT_SECTIONS);
const CustomPromptSection = MessageMeta.defineField(
  "pi:cli:extension-prompt-section",
  z.boolean(),
);

@variant("core:pi-coding-agent:preset")
export class PiCodingAgentPreset extends AgentPreset {
  declare readonly systemPrompt?: string;
  declare readonly appendSystemPrompt?: string;

  override setup(
    readSections?: ReadPromptSections,
    options?: PiPresetSetupOptions,
  ): PreparePiSystemPrompt {
    return setupPiCodingAgent(readSections ?? defaultPromptSections(this), options);
  }
}

// pi compacts once the active window exceeds contextWindow - reserveTokens.
const COMPACTION_RESERVE_TOKENS = 16384;

function resolveCompactionBudget(): number | undefined {
  const model = inject(ModelSelectionService).model;
  if (model === undefined) return undefined;
  return Math.max(model.contextWindow - COMPACTION_RESERVE_TOKENS, 0) || undefined;
}

export function createPiCodingAgentPreset(
  options: PiCodingAgentOptions = {},
): PiCodingAgentPreset {
  return PiCodingAgentPreset.create({
    id: brand<AgentPresetId>("pi-coding-agent"),
    name: "Pi Coding Agent",
    description: "Coding assistant aligned with pi-coding-agent",
    icon: piIcon,
    systemPrompt: options.systemPrompt,
    appendSystemPrompt: options.appendSystemPrompt,
  });
}

function setupPiCodingAgent(
  readSections: ReadPromptSections,
  options: PiPresetSetupOptions = {},
): PreparePiSystemPrompt {
  useContextSize();
  const context = inject(Context);
  const loop = inject(AgentLoop);
  const prepare = createPromptPlanner(readSections);
  const automaticPromptUpdates = options.automaticPromptUpdates !== false;
  if (automaticPromptUpdates) {
    context.hooks.batch.use((messages, next) =>
      next(context.pending.index === 0 ? [...prepare(messages), ...messages] : messages),
    );
  }
  loop.hooks.batchMessages.use(async (history, next) => {
    if (automaticPromptUpdates) {
      const messages = [...history, ...context.pending.messages].filter(
        (message) => !isLegacyPiPromptMessage(message),
      );
      const updates = prepare(messages);
      if (updates.length > 0) context.pending.messages.push(...updates);
    }
    return (await next(history)).filter((message) => !isLegacyPiPromptMessage(message));
  });
  inject(PiCompactionService).hooks.compact.use((input, next) =>
    next({
      ...input,
      messages: input.messages.filter((message) => !isLegacyPiPromptMessage(message)),
    }),
  );

  useCompactionConstructMessagesHook({ maxTokens: resolveCompactionBudget() });
  useCompactionHandleErrorHook();
  useToolCallBatchDedupHook();
  useToolCallDeclarationsHook();
  useToolCallExecuteHook();
  useToolCallCompaction();
  if (options.registerTools !== false) {
    useMcp();
    useReadTool();
    useBashTool();
    useEditTool();
    useWriteTool();
    useGrepTool();
    useFindTool();
    useLsTool();
  }
  return prepare;
}

function defaultPromptSections(options: PiCodingAgentOptions): ReadPromptSections {
  const cwd = inject(CwdService);
  const tools = inject(ToolCallService);
  const agentsMd = inject(AgentsMdService);
  const skills = inject(SkillsService);
  const home = homedir();

  agentsMd.useSearchDir(join(home, ".pi", "agent"));
  skills.hooks.roots.use((_, next) => [
    { directory: join(home, ".pi", "agent", "skills"), source: UserSkillSource.create() },
    ...next(),
  ]);
  skills.hooks.roots.use((targetCwd, next) => [
    { directory: join(resolve(targetCwd), ".pi", "skills"), source: ProjectSkillSource.create() },
    ...next(),
  ]);

  return () =>
    options.systemPrompt !== undefined
      ? options.systemPrompt
        ? { preamble: options.systemPrompt }
        : {}
      : buildPiSystemPromptSections({
          cwd: cwd.cwd,
          tools: tools.tools.map((tool) => tool.name),
          appendSystemPrompt: options.appendSystemPrompt,
          contextFiles: agentsMd.discover(),
          skills: skills.discover(),
        });
}

function createPromptPlanner(readSections: ReadPromptSections): PreparePiSystemPrompt {
  return (messages) => {
    const systems = snapshotSystemPrompt(
      messages.filter(
        (message): message is SystemMessage =>
          message instanceof SystemMessage && !isLegacyPiPromptMessage(message),
      ),
    );
    const previous = new Map(
      systems.map((message) => [message.sectionId, extractText(message.content)]),
    );
    const current = readSections();
    const updates: SystemMessage[] = [];
    for (const [id, text] of Object.entries(current)) {
      if (previous.get(id) !== text) updates.push(createPiPromptSection(id, text));
    }
    for (const message of systems) {
      const id = message.sectionId;
      if (
        id !== undefined &&
        !Object.hasOwn(current, id) &&
        (presetSections.has(id) || message.meta.get(CustomPromptSection))
      ) {
        updates.push(createPiPromptSection(id));
      }
    }
    return updates;
  };
}

export function createPiPromptSection(sectionId: string, text?: string): SystemMessage {
  const meta = new MessageMeta().set(SupplementaryField, true);
  if (!presetSections.has(sectionId)) meta.set(CustomPromptSection, true);
  return SystemMessage.create({
    sectionId,
    content: text === undefined ? [] : [TextBlock.create({ text })],
    meta,
  });
}

function isLegacyPiPromptMessage(message: Message): boolean {
  if (message instanceof SystemMessage && message.sectionId === undefined) {
    return extractText(message.content).startsWith(`${PI_DEFAULT_PREAMBLE}\n\n<tools>\n`);
  }
  return (
    message instanceof DeveloperMessage &&
    message.meta.get(SupplementaryField) === true &&
    /^(Updated|Removed) system prompt section "/.test(extractText(message.content))
  );
}
