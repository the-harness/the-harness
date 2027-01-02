import { dirname } from "node:path";
import { Context } from "@harness/context";
import { CwdService } from "@harness/cwd";
import { inject, optionalInject } from "@harness/di";
import { DshCompactionService } from "@harness/dsh-compaction";
import { DEFAULT_BLOCKED_AFTER_ROUNDS } from "@harness/dsh-goal";
import { DshPlanService } from "@harness/dsh-plan";
import { DEFAULT_MAX_ACTIVE_SUBAGENTS, DshSubagentService } from "@harness/dsh-subagent";
import { DshTeamService } from "@harness/dsh-team";
import {
  extractText,
  MessageMeta,
  SystemMessage,
  TextBlock,
  UserMessage,
  type Message,
} from "@harness/llm";
import { ModelSelectionService } from "@harness/model-selection";
import { SkillsService } from "@harness/skills";
import { SubagentService } from "@harness/subagent";
import { ToolCallService } from "@harness/tool-call";
import { z } from "zod";
import { discoverAgentInstructions, renderAgentInstructionsReminder } from "./instructions.ts";
import { DshRepeatToolTracker } from "./repeatToolReminder.ts";
import {
  buildRuntimeContextSections,
  renderRuntimeContextSnapshot,
  type DshApprovalPolicy,
  type DshSandboxMode,
  type RuntimeContextSection,
} from "./runtimeContext.ts";
import { extractInlineSkillInvocations, renderSkillCatalogMessage } from "./skills.ts";
import {
  buildDshSystemPromptSections,
  computeSystemPromptDelta,
  renderDshSystemPrompt,
  type DshPromptSection,
} from "./systemPrompt.ts";
import { DshTimeContextTracker } from "./timeContext.ts";

const ProcessedSkillMsgField = MessageMeta.defineField(
  "core:dsh-coding-agent:processed-skill-msg",
  z.boolean(),
);

export interface DshPromptOptions {
  readonly personaPrefix?: string;
  readonly personaSuffix?: string;
  readonly sandboxMode?: DshSandboxMode;
  readonly approvalPolicy?: DshApprovalPolicy;
  readonly maxActiveSubagents?: number;
  readonly blockedAfterConsecutiveRounds?: number;
}

export function createDshSupplementaryUserMessage(text: string): UserMessage {
  return UserMessage.create({ content: [TextBlock.create({ text })], triggersStep: false });
}

export class DshPromptService {
  private readonly context = inject(Context);
  private readonly cwd = inject(CwdService);
  private readonly skills = inject(SkillsService);
  private readonly modelSelection = inject(ModelSelectionService);
  private readonly toolCall = inject(ToolCallService);
  private readonly compaction = inject(DshCompactionService);
  private readonly plan = optionalInject(DshPlanService);
  private readonly team = optionalInject(DshTeamService);
  private readonly subagent = optionalInject(DshSubagentService);
  private readonly subagentOrigin = optionalInject(SubagentService);
  private readonly seenInstructionDigests = new Set<string>();
  private readonly pendingTouchDirs = new Set<string>();
  private readonly timeTracker = new DshTimeContextTracker();
  private readonly repeatTracker = new DshRepeatToolTracker();
  private committedSections = new Map<string, DshPromptSection>();
  private turnCounter = 0;

  constructor(private readonly options: DshPromptOptions = {}) {
  }

  private readSections(): readonly DshPromptSection[] {
    const activeTools = new Set(this.toolCall.tools.map((t) => t.name));
    return buildDshSystemPromptSections({
      model: this.modelSelection.current || "unknown",
      provider: this.modelSelection.model?.provider || "unknown",
      personaPrefix: this.options.personaPrefix,
      personaSuffix: this.options.personaSuffix,
      activeTools,
      planEntered: this.plan?.entered.value ?? false,
      planActive: this.plan?.active.value ?? false,
      teamEnabled: this.team?.isEnabled ?? false,
      isSubagent: this.subagentOrigin?.parentId !== undefined,
      maxActiveSubagents: this.options.maxActiveSubagents ?? DEFAULT_MAX_ACTIVE_SUBAGENTS,
      blockedAfterConsecutiveRounds:
        this.options.blockedAfterConsecutiveRounds ?? DEFAULT_BLOCKED_AFTER_ROUNDS,
    });
  }

  renderSystemPrompt(): string {
    return renderDshSystemPrompt(this.readSections());
  }

  private readRuntimeSections(): readonly RuntimeContextSection[] {
    return buildRuntimeContextSections({
      cwd: this.cwd.cwd,
      sandboxMode: this.options.sandboxMode ?? "danger-full-access",
      approvalPolicy: this.options.approvalPolicy ?? "ask",
      subagent: this.subagent,
      teamEnabled: this.team?.isEnabled ?? false,
    });
  }

  onFileTouch(path: string): void {
    this.pendingTouchDirs.add(dirname(path));
  }

  onToolCall(name: string, args: unknown): string | undefined {
    return this.repeatTracker.record(name, args);
  }

  buildRuntimeContext(initial: boolean): UserMessage {
    return createDshSupplementaryUserMessage(
      renderRuntimeContextSnapshot(this.readRuntimeSections(), initial),
    );
  }

  buildSkillCatalog(isUpdate: boolean, removed = false): UserMessage | undefined {
    if (removed) {
      return createDshSupplementaryUserMessage(renderSkillCatalogMessage([], true));
    }
    const discovered = this.skills.current.value;
    if (!isUpdate && discovered.length === 0) return undefined;
    return createDshSupplementaryUserMessage(renderSkillCatalogMessage(discovered, isUpdate));
  }

  onPrepareMessages(history: readonly Message[]): void {
    this.turnCounter += 1;

    if (
      this.context.length === 0 &&
      !this.context.pending.some((m) => m instanceof SystemMessage)
    ) {
      const sections = this.readSections();
      this.committedSections = new Map(sections.map((s) => [s.name, s]));
      const sysMsg = SystemMessage.create({
        content: [TextBlock.create({ text: renderDshSystemPrompt(sections) })],
      });
      const seeded: Message[] = [sysMsg];
      const instructions = discoverAgentInstructions(this.cwd.cwd, this.seenInstructionDigests);
      if (instructions.length > 0) {
        seeded.push(createDshSupplementaryUserMessage(renderAgentInstructionsReminder(instructions)));
      }
      this.context.pending.unshift(...seeded);
    } else {
      if (this.pendingTouchDirs.size > 0) {
        const dirs = [...this.pendingTouchDirs];
        this.pendingTouchDirs.clear();
        for (const dir of dirs) {
          const newly = discoverAgentInstructions(this.cwd.cwd, this.seenInstructionDigests, dir);
          if (newly.length > 0) {
            this.context.pending.push(
              createDshSupplementaryUserMessage(renderAgentInstructionsReminder(newly)),
            );
          }
        }
      }

      const currentSections = this.readSections();
      if (this.compaction.consumeSystemRebuild()) {
        this.committedSections = new Map(currentSections.map((s) => [s.name, s]));
        const sysMsg = SystemMessage.create({
          content: [TextBlock.create({ text: renderDshSystemPrompt(currentSections) })],
        });
        this.context.pending.push(sysMsg);
      } else {
        const delta = computeSystemPromptDelta(this.committedSections, currentSections);
        if (delta !== undefined) {
          this.committedSections = new Map(currentSections.map((s) => [s.name, s]));
          const sysMsg = SystemMessage.create({ content: [TextBlock.create({ text: delta })] });
          this.context.pending.push(sysMsg);
        }
      }
    }

    const discoveredSkills = this.skills.current.value;

    const timeNote = this.timeTracker.sample(this.turnCounter);
    if (timeNote !== undefined) {
      this.context.pending.push(
        createDshSupplementaryUserMessage(`<system-reminder>\n${timeNote}\n</system-reminder>`),
      );
    }

    for (const msg of [...history, ...this.context.pending]) {
      if (
        msg instanceof UserMessage &&
        msg.triggersStep &&
        !msg.meta.get(ProcessedSkillMsgField)
      ) {
        msg.meta.set(ProcessedSkillMsgField, true);
        const text = extractText(msg.content);
        for (const skillContent of extractInlineSkillInvocations(text, discoveredSkills)) {
          this.context.pending.push(createDshSupplementaryUserMessage(skillContent));
        }
      }
    }
  }
}
