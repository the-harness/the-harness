import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { AgentsMdService, type AgentsMdFile } from "@harness/agents-md";
import { CodexCompactionSummaryMessage } from "@harness/codex-compaction";
import { Context } from "@harness/context";
import { CwdService } from "@harness/cwd";
import { inject } from "@harness/di";
import {
  extractText,
  snapshotSystemPrompt,
  SystemMessage,
  TextBlock,
  UserMessage,
  type Message,
} from "@harness/llm";
import { ModelSelectionService } from "@harness/model-selection";
import { SkillsService } from "@harness/skills";
import {
  buildCodexSystemPromptSections,
  renderAgentsMd,
  renderCodexInstructions,
  renderEnvironmentContext,
  type CodexAgentsMdFile,
  type CodexAgentsMdMode,
  type CodexSystemPromptOptions,
  type CodexSystemPromptSection,
} from "./systemPrompt.ts";

const DEFAULT_PROJECT_DOC_MAX_BYTES = 32768;

export interface CodexPromptOptions extends Omit<CodexSystemPromptOptions, "skills"> {
  readonly includeEnvironmentContext?: boolean;
  readonly includeEnvironmentContextTime?: boolean;
  readonly projectDocMaxBytes?: number;
  readonly automaticPromptUpdates?: boolean;
  readonly autoCompactTokenLimit?: number;
}

function createCodexPromptSection(sectionId: string, text: string): SystemMessage {
  return SystemMessage.create({
    sectionId,
    content: [TextBlock.create({ text })],
  });
}

function createCodexFragmentMessage(text: string): UserMessage {
  return UserMessage.create({
    content: [TextBlock.create({ text })],
    triggersStep: false,
  });
}

function collectAgentsMdFiles(
  discovered: readonly AgentsMdFile[],
  codexHome: string,
  projectDocMaxBytes: number,
): CodexAgentsMdFile[] {
  const files: CodexAgentsMdFile[] = [];
  const projectDocs: AgentsMdFile[] = [];
  for (const file of discovered) {
    if (dirname(resolve(file.path)) !== codexHome) {
      projectDocs.push(file);
      continue;
    }
    const content = file.content.trim();
    if (content.length > 0) files.push({ path: file.path, content, global: true });
  }
  let remaining = projectDocMaxBytes;
  for (const file of projectDocs) {
    if (remaining === 0) break;
    const bytes = Buffer.from(file.content, "utf8");
    const content =
      bytes.length > remaining ? bytes.subarray(0, remaining).toString("utf8") : file.content;
    if (content.trim().length === 0) continue;
    files.push({ path: file.path, content });
    remaining -= Buffer.byteLength(content, "utf8");
  }
  return files;
}

export class CodexPromptService {
  private readonly context = inject(Context);
  private readonly cwd = inject(CwdService);
  private readonly agentsMd = inject(AgentsMdService);
  private readonly skills = inject(SkillsService);
  private readonly modelSelection = inject(ModelSelectionService);
  private readonly codexHome = join(homedir(), ".codex");
  private seenSummary: Message | undefined;

  constructor(private readonly options: CodexPromptOptions = {}) {
  }

  renderBaseInstructions(): string {
    return renderCodexInstructions(this.options);
  }

  resolveMaxActiveTokens(): number | undefined {
    const model = this.modelSelection.model;
    const contextWindowLimit =
      model === undefined ? undefined : Math.floor((model.contextWindow * 9) / 10);
    const configured = this.options.autoCompactTokenLimit;
    if (configured === undefined) return contextWindowLimit;
    return contextWindowLimit === undefined ? configured : Math.min(configured, contextWindowLimit);
  }

  private readSections(): readonly CodexSystemPromptSection[] {
    return buildCodexSystemPromptSections({
      ...this.options,
      skills: this.skills.current.value.map((skill) => ({
        ...skill,
        location: skill.path.display,
      })),
    });
  }

  private readAgentsMdFiles(): readonly CodexAgentsMdFile[] {
    return collectAgentsMdFiles(
      this.agentsMd.discover(),
      this.codexHome,
      this.options.projectDocMaxBytes ?? DEFAULT_PROJECT_DOC_MAX_BYTES,
    );
  }

  buildAgentsMdFragment(mode: CodexAgentsMdMode = "first"): UserMessage | undefined {
    const files = mode === "removal" ? [] : this.readAgentsMdFiles();
    if (mode === "first" && files.length === 0) return undefined;
    return createCodexFragmentMessage(renderAgentsMd(files, this.cwd.cwd, mode));
  }

  buildEnvironmentContextFragment(): UserMessage {
    return createCodexFragmentMessage(
      renderEnvironmentContext(this.cwd.cwd, {
        includeTime: this.options.includeEnvironmentContextTime !== false,
      }),
    );
  }

  async onPrepareMessages(
    history: readonly Message[],
    next: (history: readonly Message[]) => Promise<readonly Message[]>,
  ): Promise<readonly Message[]> {
    const automaticPromptUpdates = this.options.automaticPromptUpdates !== false;
    if (
      this.context.length === 0 &&
      !this.context.pending.some((m) => m instanceof SystemMessage)
    ) {
      const sections = this.readSections().map((section) =>
        createCodexPromptSection(section.id, section.text),
      );
      this.context.pending.unshift(...sections);
    } else if (automaticPromptUpdates) {
      const previous = new Map<string, string>();
      for (const message of snapshotSystemPrompt(
        [...history, ...this.context.pending].filter(
          (message): message is SystemMessage => message instanceof SystemMessage,
        ),
      )) {
        if (message.sectionId !== undefined) {
          previous.set(message.sectionId, extractText(message.content));
        }
      }
      for (const section of this.readSections()) {
        if (previous.get(section.id) !== section.text) {
          this.context.pending.push(createCodexPromptSection(section.id, section.text));
        }
      }
    }
    const messages = [...(await next(history))];
    // Codex compacts before the incoming turn, so a freshly installed summary belongs right
    // before the current user message rather than after it.
    const summary = messages.findLast(
      (message) => message instanceof CodexCompactionSummaryMessage,
    );
    if (summary !== undefined && summary !== this.seenSummary && messages.at(-1) === summary) {
      this.seenSummary = summary;
      const lastRealUser = messages.findLastIndex(
        (message) =>
          message instanceof UserMessage &&
          !(message instanceof CodexCompactionSummaryMessage) &&
          message.triggersStep,
      );
      if (lastRealUser >= 0) {
        messages.splice(messages.length - 1, 1);
        messages.splice(lastRealUser, 0, summary);
      }
    }
    return messages;
  }
}
