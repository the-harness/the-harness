import { inject } from "@harness/di";
import { toInputJsonSchema, KimiTaskRegistry } from "@harness/kimi-tools";
import { FunctionToolDeclaration, TextBlock, ToolCallBlock } from "@harness/llm";
import { ToolCallService, ToolDefinition, type ToolExecutionContext, type ToolOutput } from "@harness/tool-call";
import { z } from "zod";
import { buildProfileDescriptions, DEFAULT_PROFILE_NAME } from "./profiles.ts";
import {
  AGENT_BACKGROUND_DESCRIPTION,
  AGENT_BACKGROUND_DISABLED_DESCRIPTION,
  AGENT_DESCRIPTION_BASE,
  AGENT_FORK_DESCRIPTION,
  stripParameterProperty,
} from "./prompts.ts";
import { KimiSubagentService } from "./service.ts";
import type { KimiSubagentRunHandle, KimiSubagentRunOutcome, KimiSubagentStopReason } from "./types.ts";

export const PARTIAL_OUTPUT_NOTICE =
  "[partial output] The subagent did not finish this run. Below is the text it wrote before it ended; it is incomplete and unverified.";

export const NO_PARTIAL_OUTPUT =
  "[partial output] none — the subagent wrote no text in this run before it ended.";

export const BACKGROUND_AGENT_UNAVAILABLE =
  "Background agent execution is not available for this agent because TaskList, TaskOutput, and TaskStop are not enabled.";

export const RESUME_WITH_TYPE_UNAVAILABLE =
  "Cannot set subagent_type when resuming an existing agent. Resume by agent id only.";

export const USER_INTERRUPTED_SUBAGENT_MESSAGE =
  "The subagent was stopped before it finished by user.";

export const SUBAGENT_STOPPED_MESSAGE = "The subagent was stopped before it finished.";

const REPEAT_BREAKER_NOTICE =
  "notice: The subagent was stopped by the repeat breaker after issuing the same tool call repeatedly. The summary below is its handoff, not a finished result.";

const RESUME_NEXT_STEP =
  "next_step: Resume to continue where it stopped, or take over the task yourself; if neither works, report the failure to the user.";

const NEXT_STEP_BY_REASON: Readonly<Record<KimiSubagentStopReason, string | undefined>> = {
  completed: undefined,
  repeat_breaker:
    "next_step: The subagent was stuck on one tool call. If you resume it, change the instructions or supply the missing input; otherwise continue the work yourself.",
  cancelled: "next_step: The user stopped this subagent. Do not restart it unless the user asks.",
  filtered:
    "next_step: Resuming is unlikely to help; rephrase or split the task before trying again.",
  max_tokens: RESUME_NEXT_STEP,
  max_steps: RESUME_NEXT_STEP,
  provider_error: RESUME_NEXT_STEP,
  no_final_message: RESUME_NEXT_STEP,
  stopped: RESUME_NEXT_STEP,
  timed_out: RESUME_NEXT_STEP,
  error: RESUME_NEXT_STEP,
};

export const SubagentToolInputSchema = z.preprocess(
  (input) => {
    if (typeof input !== "object" || input === null || Array.isArray(input)) {
      return input;
    }
    const record = input as Record<string, unknown>;
    const normalized = { ...record };
    const hasResumeId =
      typeof normalized["resume"] === "string" && normalized["resume"].trim().length > 0;
    const hasSubagentType =
      typeof normalized["subagent_type"] === "string" && normalized["subagent_type"].length > 0;
    const hasFork = normalized["fork"] === true;
    if (!hasSubagentType && !hasResumeId && !hasFork) {
      normalized["subagent_type"] = DEFAULT_PROFILE_NAME;
    } else if (!hasSubagentType) {
      delete normalized["subagent_type"];
    }
    return normalized;
  },
  z.object({
    prompt: z.string().describe("Full task prompt for the subagent"),
    description: z.string().describe("Short task description (3-5 words) for UI display"),
    subagent_type: z
      .string()
      .optional()
      .describe(
        'One of the available agent types (see "Available agent types" in this tool description). Defaults to "coder" when omitted.',
      ),
    resume: z
      .string()
      .optional()
      .describe(
        "Optional agent ID to resume instead of creating a new instance. When set, do not also pass subagent_type — the resumed agent keeps its own type, and supplying both is rejected.",
      ),
    run_in_background: z
      .boolean()
      .optional()
      .describe(
        "If true, return immediately without waiting for completion. Prefer false unless the task can run independently and there is a clear benefit to not waiting.",
      ),
    fork: z
      .boolean()
      .optional()
      .describe(
        "Start with a snapshot of your completed conversation history, inheriting your current agent type, model, and tool set.",
      ),
    model: z
      .string()
      .optional()
      .describe(
        'Which model to run the subagent on: one of the aliases listed under "Available models" in this tool description. When omitted, the configured default model is used. Ignored when resuming — resumed subagents keep their own model.',
      ),
  }),
);

export type SubagentToolInput = z.infer<typeof SubagentToolInputSchema>;

const BASE_AGENT_SCHEMA = toInputJsonSchema(SubagentToolInputSchema);

function resumeHint(agentId: string, prompt: string): string {
  return `resume_hint: Continue with Agent(resume="${agentId}", prompt="${prompt}"). Use agent_id only; do not set subagent_type. The subagent retains its prior context; redo any unfinished tool call if its result was lost.`;
}

function formatBackgroundAgentResult(
  taskId: string,
  handle: KimiSubagentRunHandle,
  description: string,
  allowBackground: boolean,
  detachedByUser: boolean,
): string {
  const nextStep = allowBackground
    ? "next_step: The completion arrives automatically in a later turn — do NOT wait, poll, or call TaskOutput on it; continue with other work or hand back to the user. (If you have nothing to do until it finishes, run such tasks in the foreground next time.)"
    : "next_step: The completion arrives automatically in a later turn.";
  return [
    `task_id: ${taskId}`,
    "status: running",
    `agent_id: ${handle.agentId}`,
    `actual_subagent_type: ${handle.profileName}`,
    "automatic_notification: true",
    "",
    `description: ${description}`,
    "",
    detachedByUser ? `note: The user moved this subagent to the background.\n${nextStep}` : nextStep,
    `resume_hint: To continue or recover this same subagent later, call Agent(resume="${handle.agentId}", prompt="..."). The parameter is agent_id ("${handle.agentId}"), NOT task_id ("${taskId}") or source_id from a later <notification>. Recovery cases: a later <notification type="task.lost" | "task.failed" | "task.killed"> for this subagent — its conversation history is preserved across session restarts and resume will pick it up.`,
  ].join("\n");
}

function formatForegroundAgentSuccess(outcome: KimiSubagentRunOutcome): string {
  const lines = [
    `agent_id: ${outcome.agentId}`,
    `actual_subagent_type: ${outcome.profileName}`,
    "status: completed",
    `stop_reason: ${outcome.stopReason}`,
  ];
  if (outcome.stopReason === "repeat_breaker") lines.push(REPEAT_BREAKER_NOTICE);
  lines.push("", "[summary]", outcome.result, "", resumeHint(outcome.agentId, "..."));
  const next = NEXT_STEP_BY_REASON[outcome.stopReason];
  if (next !== undefined) lines.push(next);
  return lines.join("\n");
}

function formatForegroundAgentFailure(outcome: KimiSubagentRunOutcome): string {
  const message =
    outcome.stopReason === "cancelled"
      ? USER_INTERRUPTED_SUBAGENT_MESSAGE
      : outcome.error ?? SUBAGENT_STOPPED_MESSAGE;
  const partial = outcome.result.trim();
  const partialSection =
    partial.length > 0 ? `${PARTIAL_OUTPUT_NOTICE}\n\n${partial}` : NO_PARTIAL_OUTPUT;
  const lines = [
    `agent_id: ${outcome.agentId}`,
    `actual_subagent_type: ${outcome.profileName}`,
    "status: failed",
    `stop_reason: ${outcome.stopReason}`,
    "",
    `subagent error: ${message}`,
    "",
    partialSection,
    "",
  ];
  if (outcome.stopReason !== "cancelled") lines.push(resumeHint(outcome.agentId, "continue"));
  const next = NEXT_STEP_BY_REASON[outcome.stopReason];
  if (next !== undefined) lines.push(next);
  return lines.join("\n");
}

class KimiAgentToolDefinition extends ToolDefinition {
  override readonly name = "Agent";
  private readonly subagents: KimiSubagentService;
  private readonly toolCall: ToolCallService;

  constructor(subagents: KimiSubagentService, toolCall: ToolCallService) {
    super();
    this.subagents = subagents;
    this.toolCall = toolCall;
  }

  private canRunInBackground(): boolean {
    const names = new Set(this.toolCall.tools.map((t) => t.name));
    return names.has("TaskList") && names.has("TaskOutput") && names.has("TaskStop");
  }

  private buildDescription(): string {
    const bg = this.canRunInBackground()
      ? AGENT_BACKGROUND_DESCRIPTION
      : AGENT_BACKGROUND_DISABLED_DESCRIPTION;
    let description = `${AGENT_DESCRIPTION_BASE}\n\n${bg}`;
    if (this.subagents.enableFork) {
      description += `\n\n${AGENT_FORK_DESCRIPTION}`;
    }
    const availableToolNames = this.toolCall.tools.map((t) => t.name);
    const profiles = this.subagents.profiles.allowedTargets("agent");
    const typeLines = buildProfileDescriptions(profiles, availableToolNames);
    if (typeLines.length > 0) {
      description += `\n\nAvailable agent types (pass via subagent_type):\n${typeLines}`;
    }
    if (this.subagents.exposesModelChoice) {
      const modelLines = this.subagents.secondaryModels
        .map((m) => `- ${m.alias}: ${m.description ?? `${m.provider}/${m.model}`}`)
        .join("\n");
      description += `\n\nAvailable models (pass via model):\n${modelLines}`;
    }
    return description;
  }

  private buildParameters(): Record<string, unknown> {
    let schema = BASE_AGENT_SCHEMA;
    if (!this.subagents.exposesModelChoice) {
      schema = stripParameterProperty(schema, "model");
    }
    if (!this.subagents.enableFork) {
      schema = stripParameterProperty(schema, "fork");
    }
    return schema;
  }

  override declaration(): FunctionToolDeclaration {
    return FunctionToolDeclaration.create({
      name: this.name,
      description: this.buildDescription(),
      parameters: this.buildParameters(),
    });
  }

  override async invoke(call: ToolCallBlock, ctx: ToolExecutionContext): Promise<ToolOutput> {
    ctx.abortSignal.throwIfAborted();
    const raw = call.arguments.trim() === "" ? {} : (JSON.parse(call.arguments) as unknown);
    const parsed = SubagentToolInputSchema.safeParse(raw);
    if (!parsed.success) {
      const issues = parsed.error.issues.map((i) => `${i.path.join(".")} ${i.message}`.trim());
      throw new Error(`Invalid args for tool "Agent": ${issues.join("; ")}`);
    }

    const args = parsed.data;
    const rawRecord =
      typeof raw === "object" && raw !== null && !Array.isArray(raw)
        ? (raw as Record<string, unknown>)
        : {};
    const requestedProfile =
      typeof rawRecord["subagent_type"] === "string" && rawRecord["subagent_type"].length > 0
        ? rawRecord["subagent_type"]
        : undefined;
    const resumeId = args.resume?.trim();
    const isResume = resumeId !== undefined && resumeId.length > 0;

    if (isResume && requestedProfile !== undefined) {
      throw new Error(RESUME_WITH_TYPE_UNAVAILABLE);
    }

    if (args.fork === true) {
      const compatError = this.subagents.checkForkCompatibility({
        subagentType: requestedProfile,
        model: args.model,
        resume: resumeId,
      });
      if (compatError !== undefined) throw new Error(compatError);
    }

    const allowBackground = this.canRunInBackground();
    const runInBackground = args.run_in_background === true;
    if (runInBackground && !allowBackground) {
      throw new Error(BACKGROUND_AGENT_UNAVAILABLE);
    }

    const handle = await this.subagents.launch({
      prompt: args.prompt,
      description: args.description,
      profileName: isResume ? undefined : (requestedProfile ?? (args.fork ? "agent" : DEFAULT_PROFILE_NAME)),
      resumeAgentId: isResume ? resumeId : undefined,
      runInBackground,
      fork: args.fork === true,
      model: args.model,
      parentToolCallId: ctx.callId,
      signal: ctx.abortSignal,
    });

    if (runInBackground) {
      void handle.completion.catch(() => {});
      return [
        TextBlock.create({
          text: formatBackgroundAgentResult(
            handle.taskId ?? handle.agentId,
            handle,
            args.description,
            allowBackground,
            false,
          ),
        }),
      ];
    }

    const outcome = await new Promise<KimiSubagentRunOutcome>((resolve) => {
      let settled = false;
      let releaseSignal: AbortSignal | undefined;
      const onSteer = () => {
        if (allowBackground) handle.detach();
      };
      const cleanup = () => {
        releaseSignal?.removeEventListener("abort", onSteer);
      };
      handle.onDetach(() => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve({
          agentId: handle.agentId,
          profileName: handle.profileName,
          status: "backgrounded",
          stopReason: "completed",
          result: "",
          taskId: handle.taskId,
          detachedByUser: true,
        });
      });
      if (allowBackground) {
        releaseSignal = ctx.acceptRelease();
        if (releaseSignal.aborted) onSteer();
        else releaseSignal.addEventListener("abort", onSteer, { once: true });
      }
      void handle.completion.then((res) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(res);
      });
    });

    if (outcome.status === "backgrounded") {
      return [
        TextBlock.create({
          text: formatBackgroundAgentResult(
            handle.taskId ?? handle.agentId,
            handle,
            args.description,
            allowBackground,
            true,
          ),
        }),
      ];
    }

    if (outcome.status !== "completed") {
      throw new Error(formatForegroundAgentFailure(outcome));
    }

    return [TextBlock.create({ text: formatForegroundAgentSuccess(outcome) })];
  }
}

export function useAgentTool(): void {
  const subagents = inject(KimiSubagentService);
  const toolCall = inject(ToolCallService);
  const tasks = inject(KimiTaskRegistry);
  subagents.attachTaskRegistry(tasks);
  toolCall.useTool(new KimiAgentToolDefinition(subagents, toolCall));
}
