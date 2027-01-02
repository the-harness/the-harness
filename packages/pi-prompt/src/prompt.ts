import { AgentsMdService } from "@harness/agents-md";
import { Context } from "@harness/context";
import { CwdService } from "@harness/cwd";
import { inject, optionalInject } from "@harness/di";
import {
  DeveloperMessage,
  extractText,
  MessageMeta,
  snapshotSystemPrompt,
  SystemMessage,
  TextBlock,
  type Message,
} from "@harness/llm";
import { ModelContextWindowField, ModelMaxTokensField } from "@harness/model";
import { ModelSelectionService } from "@harness/model-selection";
import type { CompactionInput } from "@harness/pi-compaction";
import { SkillsService } from "@harness/skills";
import { ToolCallService } from "@harness/tool-call";
import { z } from "zod";
import {
  buildPiSystemPromptSections,
  PI_DEFAULT_PREAMBLE,
  PI_SYSTEM_PROMPT_SECTIONS,
} from "./systemPrompt.ts";

export type ReadPromptSections = () => Readonly<Record<string, string>>;
export type PreparePiSystemPrompt = (messages: readonly Message[]) => readonly SystemMessage[];

export interface PiPromptOptions {
  readonly systemPrompt?: string;
  readonly appendSystemPrompt?: string;
  readonly readSections?: ReadPromptSections;
  readonly automaticPromptUpdates?: boolean;
}

const presetSections = new Set<string>(PI_SYSTEM_PROMPT_SECTIONS);
const CustomPromptSection = MessageMeta.defineField("pi:cli:extension-prompt-section", z.boolean());

// pi compacts once the active window exceeds contextWindow - reserveTokens.
const COMPACTION_RESERVE_TOKENS = 16384;

export function createPiPromptSection(sectionId: string, text?: string): SystemMessage {
  const meta = new MessageMeta();
  if (!presetSections.has(sectionId)) meta.set(CustomPromptSection, true);
  return SystemMessage.create({
    sectionId,
    content: text === undefined ? [] : [TextBlock.create({ text })],
    meta,
  });
}

export function isLegacyPiPromptMessage(message: Message): boolean {
  if (message instanceof SystemMessage && message.sectionId === undefined) {
    return extractText(message.content).startsWith(`${PI_DEFAULT_PREAMBLE}\n\n<tools>\n`);
  }
  return (
    message instanceof DeveloperMessage &&
    /^(Updated|Removed) system prompt section "/.test(extractText(message.content))
  );
}

export class PiPromptService {
  private readonly context = inject(Context);
  private readonly cwd = optionalInject(CwdService);
  private readonly tools = optionalInject(ToolCallService);
  private readonly agentsMd = optionalInject(AgentsMdService);
  private readonly skills = optionalInject(SkillsService);
  private readonly modelSelection = optionalInject(ModelSelectionService);

  constructor(private readonly options: PiPromptOptions = {}) {}

  readSections(): Readonly<Record<string, string>> {
    if (this.options.readSections !== undefined) {
      return this.options.readSections();
    }
    if (this.options.systemPrompt !== undefined) {
      return this.options.systemPrompt ? { preamble: this.options.systemPrompt } : {};
    }
    return buildPiSystemPromptSections({
      cwd: this.cwd?.cwd ?? "",
      tools: this.tools?.tools.map((tool) => tool.name) ?? [],
      appendSystemPrompt: this.options.appendSystemPrompt,
      contextFiles: this.agentsMd?.discover() ?? [],
      skills:
        this.skills?.current.value.map((skill) => ({ ...skill, location: skill.path.display })) ??
        [],
    });
  }

  prepare(messages: readonly Message[]): readonly SystemMessage[] {
    const systems = snapshotSystemPrompt(
      messages.filter(
        (message): message is SystemMessage =>
          message instanceof SystemMessage && !isLegacyPiPromptMessage(message),
      ),
    );
    const previous = new Map(
      systems.map((message) => [message.sectionId, extractText(message.content)]),
    );
    const current = this.readSections();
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
  }

  resolveCompactionBudget(): number | undefined {
    const model = this.modelSelection?.model;
    if (model === undefined) return undefined;
    const contextWindow = model.get(ModelContextWindowField) ?? 0;
    if (contextWindow <= 0) return undefined;
    const maxOutputTokens = Math.max(model.get(ModelMaxTokensField) ?? 0, 0);
    const inputLimit = contextWindow - maxOutputTokens;
    if (inputLimit <= 0) return undefined;
    const capped = Math.min(Math.floor(inputLimit * 0.85), inputLimit - COMPACTION_RESERVE_TOKENS);
    return (capped > 0 ? capped : Math.floor(inputLimit * 0.8)) || undefined;
  }

  async onPrepareMessages(
    history: readonly Message[],
    next: (history: readonly Message[]) => Promise<readonly Message[]>,
  ): Promise<readonly Message[]> {
    if (this.options.automaticPromptUpdates !== false) {
      if (this.context.length === 0) {
        this.context.pending.unshift(...this.prepare(this.context.pending));
      } else {
        const messages = [...history, ...this.context.pending].filter(
          (message) => !isLegacyPiPromptMessage(message),
        );
        const updates = this.prepare(messages);
        if (updates.length > 0) this.context.pending.push(...updates);
      }
    }
    return (await next(history)).filter((message) => !isLegacyPiPromptMessage(message));
  }

  onCompact(
    input: CompactionInput,
    next: (input: CompactionInput) => Promise<readonly Message[]>,
  ): Promise<readonly Message[]> {
    return next({
      ...input,
      messages: input.messages.filter((message) => !isLegacyPiPromptMessage(message)),
    });
  }
}
