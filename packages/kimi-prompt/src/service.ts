import { homedir } from "node:os";
import { join } from "node:path";
import { Context } from "@harness/context";
import { CwdService } from "@harness/cwd";
import { inject, optionalInject } from "@harness/di";
import { KimiPlanService } from "@harness/kimi-plan";
import type { KimiAgentProfile } from "@harness/kimi-subagent";
import { KimiTodoService } from "@harness/kimi-todo";
import { SystemMessage, TextBlock, type Message } from "@harness/llm";
import { SkillsService } from "@harness/skills";
import { ToolCallService } from "@harness/tool-call";
import {
  getOsKind,
  getShellInfo,
  KIMI_BRAND_HOME,
  listDirectory,
  loadAgentsMd,
  renderSkillListing,
} from "./promptContext.ts";
import { dateChangedReminder, dateReminder, todoStaleReminder } from "./reminders.ts";
import { renderKimiSystemPrompt } from "./systemPrompt.ts";

export const KIMI_PROMPT_SECTION_ID = "kimi-coding-agent:prompt";

export interface KimiPromptOptions {
  readonly productName?: string;
  readonly systemPrompt?: string;
  readonly appendSystemPrompt?: string;
  readonly isSubagent?: boolean;
  readonly profile?: KimiAgentProfile;
  readonly allowTool?: (name: string) => boolean;
}

export class KimiPromptService {
  private readonly context = inject(Context);
  private readonly cwd = inject(CwdService);
  private readonly skills = inject(SkillsService);
  private readonly toolCall = inject(ToolCallService);
  private readonly todo = optionalInject(KimiTodoService);
  private readonly plan = optionalInject(KimiPlanService);
  private readonly brandHome = join(homedir(), KIMI_BRAND_HOME);
  private lastDate: string | undefined;

  constructor(private readonly options: KimiPromptOptions = {}) {
  }

  private buildPrompt(): string {
    const shell = getShellInfo();
    const isSubagent = this.options.isSubagent ?? false;
    const allowTool = this.options.allowTool ?? (() => true);
    return renderKimiSystemPrompt({
      productName: this.options.productName,
      customSystemPrompt: isSubagent ? undefined : this.options.systemPrompt,
      appendSystemPrompt: isSubagent ? undefined : this.options.appendSystemPrompt,
      cwd: this.cwd.cwd,
      osKind: getOsKind(),
      shellName: shell.name,
      shellPath: shell.path,
      cwdListing: listDirectory(this.cwd.cwd, true),
      agentsMd: loadAgentsMd(this.cwd.cwd, this.brandHome),
      skills: renderSkillListing(this.skills.current.value, {
        roots: this.skills.roots().map((root) => root.directory.display),
      }),
      roleAdditional: this.options.profile?.roleInstructions,
      readOnly: this.options.profile?.readOnly,
      skillActive: this.toolCall.tools.some((tool) => tool.name === "Skill"),
      todoListActive: this.todo !== undefined && allowTool("TodoList"),
      planModeAvailable: !isSubagent && this.plan !== undefined,
    });
  }

  buildPromptMessage(): SystemMessage {
    return SystemMessage.create({
      sectionId: KIMI_PROMPT_SECTION_ID,
      content: [TextBlock.create({ text: this.buildPrompt() })],
    });
  }

  collectReminders(history: readonly Message[]): readonly Message[] {
    const messages = [...history, ...this.context.pending];
    const injected: Message[] = [];

    if (this.lastDate === undefined) {
      const reminder = dateReminder();
      this.lastDate = reminder.date;
      injected.push(reminder.message);
    } else {
      const reminder = dateChangedReminder();
      if (reminder.date !== this.lastDate) {
        this.lastDate = reminder.date;
        injected.push(reminder.message);
      }
    }

    if (this.todo !== undefined) {
      const todo = this.todo;
      const reminder = todoStaleReminder(messages, {
        active: true,
        todos: () => todo.todos,
      });
      if (reminder !== undefined) injected.push(reminder);
    }

    return injected;
  }
}
