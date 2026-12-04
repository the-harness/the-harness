import { inject } from "@harness/di";
import {
  DEFAULT_PROFILE_NAME,
  KimiSubagentService,
  stripParameterProperty,
} from "@harness/kimi-subagent";
import { toInputJsonSchema } from "@harness/kimi-tools";
import { FunctionToolDeclaration, TextBlock, ToolCallBlock } from "@harness/llm";
import { ToolCallService, ToolDefinition, type ToolExecutionContext, type ToolOutput } from "@harness/tool-call";
import { z } from "zod";
import type { QueuedSwarmTask, SwarmBatchRunResult } from "./agentRunBatch.ts";
import {
  AGENT_SWARM_DESCRIPTION,
  AGENT_SWARM_FORK_DESCRIPTION,
  SWARM_MODE_OFF_MESSAGE,
} from "./prompts.ts";
import { KimiSwarmService, resolveSwarmTimeoutMs } from "./service.ts";

export const PROMPT_TEMPLATE_PLACEHOLDER = "{{item}}";
export const MAX_AGENT_SWARM_SUBAGENTS = 128;

export const AgentSwarmToolInputSchema = z
  .object({
    description: z
      .string()
      .trim()
      .min(1)
      .describe("Short description for the whole swarm."),
    subagent_type: z
      .string()
      .trim()
      .min(1)
      .optional()
      .describe(
        "Subagent type used for every new subagent spawned from items; defaults to coder when omitted. Resumed subagents always keep their original type, so passing subagent_type together with resume_agent_ids is allowed — it only affects the item-based spawns.",
      ),
    prompt_template: z
      .string()
      .trim()
      .min(1)
      .optional()
      .describe(
        `Prompt template for each subagent. The ${PROMPT_TEMPLATE_PLACEHOLDER} placeholder is replaced with each item value.`,
      ),
    items: z
      .array(z.string().trim().min(1))
      .max(MAX_AGENT_SWARM_SUBAGENTS)
      .optional()
      .describe(
        `Values used to fill ${PROMPT_TEMPLATE_PLACEHOLDER}. Each item launches one new subagent.`,
      ),
    fork: z
      .boolean()
      .optional()
      .describe(
        "Start every item-spawned subagent with a snapshot of your completed conversation history, inheriting your current agent type, model, and tool set.",
      ),
    resume_agent_ids: z
      .record(z.string().trim().min(1), z.string().trim().min(1))
      .optional()
      .describe(
        "Map of existing subagent agent_id to the prompt used to resume that subagent. These resumed subagents are launched before new item-based subagents.",
      ),
    model: z
      .string()
      .optional()
      .describe(
        'Which model to run the item-spawned subagents on: one of the aliases listed under "Available models" in this tool description. When omitted, the configured default model is used. Resumed subagents always keep their own model.',
      ),
  })
  .strict();

export type AgentSwarmToolInput = z.infer<typeof AgentSwarmToolInputSchema>;

type AgentSwarmSpec =
  | {
      readonly kind: "spawn";
      readonly index: number;
      readonly item: string;
      readonly prompt: string;
    }
  | {
      readonly kind: "resume";
      readonly index: number;
      readonly agentId: string;
      readonly item?: string;
      readonly prompt: string;
    };

const BASE_SWARM_SCHEMA = toInputJsonSchema(AgentSwarmToolInputSchema);

function escapeXmlAttribute(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function createAgentSwarmSpecs(
  args: AgentSwarmToolInput,
  getResumeItem: (agentId: string) => string | undefined,
): AgentSwarmSpec[] {
  const resumeEntries = Object.entries(args.resume_agent_ids ?? {}).map(([agentId, prompt]) => ({
    agentId: agentId.trim(),
    prompt: prompt.trim(),
  }));
  const items = (args.items ?? []).map((item) => item.trim());
  const itemCount = items.length;
  const resumeCount = resumeEntries.length;
  const totalCount = resumeCount + itemCount;

  if (resumeCount === 0 && itemCount < 2) {
    throw new Error("AgentSwarm requires at least 2 items unless resume_agent_ids is provided.");
  }
  if (totalCount > MAX_AGENT_SWARM_SUBAGENTS) {
    throw new Error(`AgentSwarm supports at most ${String(MAX_AGENT_SWARM_SUBAGENTS)} subagents.`);
  }
  const promptTemplate = args.prompt_template?.trim();
  if (items.length > 0 && (!promptTemplate || promptTemplate.length === 0)) {
    throw new Error("prompt_template is required when items are provided.");
  }
  if (promptTemplate !== undefined && !promptTemplate.includes(PROMPT_TEMPLATE_PLACEHOLDER)) {
    throw new Error(`prompt_template must include the ${PROMPT_TEMPLATE_PLACEHOLDER} placeholder.`);
  }

  const seenPrompts = new Map<string, number>();
  const specs: AgentSwarmSpec[] = [];
  for (const entry of resumeEntries) {
    specs.push({
      kind: "resume",
      index: specs.length + 1,
      agentId: entry.agentId,
      item: getResumeItem(entry.agentId),
      prompt: entry.prompt,
    });
  }
  if (items.length > 0) {
    const template = promptTemplate!;
    items.forEach((item, index) => {
      const prompt = template.split(PROMPT_TEMPLATE_PLACEHOLDER).join(item);
      const previousIndex = seenPrompts.get(prompt);
      if (previousIndex !== undefined) {
        throw new Error(
          `Duplicate subagent prompts from items ${String(previousIndex)} and ${String(index + 1)}. AgentSwarm requires distinct subagents.`,
        );
      }
      seenPrompts.set(prompt, index + 1);
      specs.push({
        kind: "spawn",
        index: specs.length + 1,
        item,
        prompt,
      });
    });
  }
  return specs;
}

function renderSwarmSummary(completed: number, failed: number, aborted = 0): string {
  const parts: string[] = [];
  if (completed > 0) parts.push(`completed: ${String(completed)}`);
  if (failed > 0) parts.push(`failed: ${String(failed)}`);
  if (aborted > 0) parts.push(`aborted: ${String(aborted)}`);
  return parts.join(", ");
}

function renderSwarmResults(results: readonly SwarmBatchRunResult<AgentSwarmSpec>[]): string {
  const completed = results.filter((r) => r.status === "completed").length;
  const failed = results.filter((r) => r.status === "failed").length;
  const aborted = results.filter((r) => r.status === "aborted").length;
  const shouldRenderResumeHint =
    results.some((r) => r.status !== "completed" || r.stopReason !== undefined) &&
    results.some((r) => r.agentId !== undefined);
  const lines = [
    "<agent_swarm_result>",
    `<summary>${renderSwarmSummary(completed, failed, aborted)}</summary>`,
  ];
  if (shouldRenderResumeHint) {
    lines.push(
      "<resume_hint>Call AgentSwarm with resume_agent_ids using the agent_id values in this result to continue unfinished work.</resume_hint>",
    );
  }
  for (const result of results) {
    const spec = result.task.data;
    const agentId = result.agentId === undefined ? "" : ` agent_id="${escapeXmlAttribute(result.agentId)}"`;
    const mode = spec.kind === "resume" ? ' mode="resume"' : "";
    const item = spec.item === undefined ? "" : ` item="${escapeXmlAttribute(spec.item)}"`;
    const state = result.state === undefined ? "" : ` state="${result.state}"`;
    const stopReason =
      result.stopReason === undefined ? "" : ` stop_reason="${escapeXmlAttribute(result.stopReason)}"`;
    const body =
      result.status === "completed" ? (result.result ?? "") : (result.error ?? "unknown error");
    lines.push(
      `<subagent${mode}${agentId}${item}${state} outcome="${result.status}"${stopReason}>${body}</subagent>`,
    );
  }
  lines.push("</agent_swarm_result>");
  return lines.join("\n");
}

class KimiAgentSwarmToolDefinition extends ToolDefinition {
  override readonly name = "AgentSwarm";
  private readonly swarm: KimiSwarmService;
  private readonly subagents: KimiSubagentService;

  constructor(swarm: KimiSwarmService, subagents: KimiSubagentService) {
    super();
    this.swarm = swarm;
    this.subagents = subagents;
  }

  private buildDescription(): string {
    let description = AGENT_SWARM_DESCRIPTION;
    if (this.subagents.enableFork) {
      description += `\n\n${AGENT_SWARM_FORK_DESCRIPTION}`;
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
    let schema = BASE_SWARM_SCHEMA;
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
    if (!this.swarm.isActive) {
      throw new Error(SWARM_MODE_OFF_MESSAGE);
    }

    const raw = call.arguments.trim() === "" ? {} : (JSON.parse(call.arguments) as unknown);
    const parsed = AgentSwarmToolInputSchema.safeParse(raw);
    if (!parsed.success) {
      const issues = parsed.error.issues.map((i) => `${i.path.join(".")} ${i.message}`.trim());
      throw new Error(`Invalid args for tool "AgentSwarm": ${issues.join("; ")}`);
    }

    const args = parsed.data;
    if (args.fork === true) {
      const compatError = this.subagents.checkForkCompatibility({
        subagentType: args.subagent_type,
        model: args.model,
        resume: Object.keys(args.resume_agent_ids ?? {})[0],
      });
      if (compatError !== undefined) throw new Error(compatError);
    }

    const profileName = args.fork
      ? "agent"
      : (args.subagent_type?.trim() || DEFAULT_PROFILE_NAME);
    const timeoutMs = resolveSwarmTimeoutMs();
    const specs = createAgentSwarmSpecs(
      args,
      (agentId) => this.subagents.snapshot(agentId)?.swarmItem,
    );

    const tasks: QueuedSwarmTask<AgentSwarmSpec>[] = specs.map((spec) => {
      const label = spec.kind === "resume" ? "resume" : profileName;
      return {
        data: spec,
        kind: spec.kind,
        profileName: spec.kind === "resume" ? "subagent" : profileName,
        prompt: spec.prompt,
        description: `${args.description} #${String(spec.index)} (${label})`,
        parentToolCallId: ctx.callId,
        swarmIndex: spec.index,
        swarmItem: spec.item,
        resumeAgentId: spec.kind === "resume" ? spec.agentId : undefined,
        fork: args.fork === true ? true : undefined,
        model: args.model,
        timeoutMs,
        signal: ctx.abortSignal,
      };
    });

    const results = await this.swarm.runBatch({
      toolCallId: ctx.callId,
      description: args.description,
      subagentType: profileName,
      tasks,
      signal: ctx.abortSignal,
    });

    return [TextBlock.create({ text: renderSwarmResults(results) })];
  }
}

export function useAgentSwarmTool(): void {
  const swarm = inject(KimiSwarmService);
  const subagents = inject(KimiSubagentService);
  swarm.mountAgentHooks();
  inject(ToolCallService).useTool(new KimiAgentSwarmToolDefinition(swarm, subagents));
}
