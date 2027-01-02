import { ReasoningCapabilityField } from "@harness/model-selection";
import { dshTool } from "@harness/dsh-tools";
import { TextBlock, ToolResultMessage } from "@harness/llm";
import type { ModelProviderManager } from "@harness/model-provider";
import { z } from "zod";
import type { DshSubagentService } from "./service.ts";

function subagentDescription(inheritsConversation: boolean): string {
  const base = inheritsConversation
    ? "Delegate a task to a subagent that inherits this conversation: a child agent seeded with all completed turns so far (it does not see the current in-flight turn). Use this when the subtask builds on this conversation's context — a follow-up analysis, a review, a continuation — without consuming this conversation's context for the work itself. You receive its result, not its intermediate steps."
    : "Delegate a self-contained task to a subagent (a separate agent that works in its own context) to offload focused, independent work — research, a scoped implementation, an analysis — so it does not consume this conversation's context. The subagent returns its result, not its intermediate steps.";
  const lifecycle =
    " This tool starts an independently managed subagent and immediately returns its name. If you are still online when it finishes, the runtime automatically delivers its completion notice. The notice includes the final answer unless the child sent you a message just before finishing. Use `send_message` to steer it while running or continue its conversation after it finishes.";
  const cacheNote = inheritsConversation
    ? " Changing the route can prevent provider-side reuse of the inherited conversation prefix."
    : "";
  return `${base}${lifecycle}${cacheNote}`;
}

const spawnParams = z.object({
  description: z
    .string()
    .describe(
      "A short (3-5 word) description of the delegated task, for display. Use the language of the user's current request.",
    ),
  name: z
    .string()
    .optional()
    .describe(
      "Optional short name for the subagent, unique among the subagents you create: lower-case letters, digits, and hyphens, starting with a letter, at most 32 characters; lead is reserved for the root agent. Omitted names default to agent-1, agent-2, and so on.",
    ),
  prompt: z
    .string()
    .describe(
      "The complete, self-contained task for the subagent. It does not share this conversation's context, so include everything it needs.",
    ),
  provider: z
    .string()
    .optional()
    .describe(
      "LLM provider id for the subagent; requires `model`. Set only when the task needs a different model; omit `provider`, `model`, and `reasoning_effort` to run the subagent on your current model and reasoning effort. Use a provider id listed by `list_subagent_models`.",
    ),
  model: z.string().optional().describe("Model id within that provider; requires `provider`."),
  reasoning_effort: z
    .string()
    .optional()
    .describe(
      "Reasoning effort id; requires `provider` and `model`. Omit to use that model's default effort.",
    ),
});

const forkParams = z.object({
  description: z
    .string()
    .describe(
      "A short (3-5 word) description of the delegated task, for display. Use the language of the user's current request.",
    ),
  name: z
    .string()
    .optional()
    .describe(
      "Optional short name for the subagent, unique among the subagents you create: lower-case letters, digits, and hyphens, starting with a letter, at most 32 characters; lead is reserved for the root agent. Omitted names default to agent-1, agent-2, and so on.",
    ),
  prompt: z
    .string()
    .describe(
      "The task for the subagent. It already sees this conversation's completed turns, so build on them freely and state only what is new.",
    ),
});

export function createSubagentTool(dshSubagent: DshSubagentService) {
  return dshTool({
    name: "subagent",
    description: subagentDescription(false),
    parameters: spawnParams,
    async execute(args, ctx) {
      const { modelId, reasoning } = dshSubagent.resolveModel(
        args.provider,
        args.model,
        args.reasoning_effort,
      );
      const text = await dshSubagent.launchSubagent({
        description: args.description,
        name: args.name,
        prompt: args.prompt,
        fork: false,
        modelId,
        reasoning,
      });
      return ToolResultMessage.create({
        toolCallId: ctx.callId,
        toolName: ctx.toolName,
        content: [TextBlock.create({ text })],
      });
    },
  });
}

export function createSubagentForkTool(dshSubagent: DshSubagentService) {
  return dshTool({
    name: "subagent_fork",
    description: subagentDescription(true),
    parameters: forkParams,
    async execute(args, ctx) {
      const text = await dshSubagent.launchSubagent({
        description: args.description,
        name: args.name,
        prompt: args.prompt,
        fork: true,
        callId: ctx.callId,
      });
      return ToolResultMessage.create({
        toolCallId: ctx.callId,
        toolName: ctx.toolName,
        content: [TextBlock.create({ text })],
      });
    },
  });
}

export function createSendMessageTool(dshSubagent: DshSubagentService) {
  return dshTool({
    name: "send_message",
    description:
      "Send a message to an agent. A working agent receives it at its next step; an idle agent starts a new turn with it. Returns delivery confirmation.",
    parameters: z.object({
      agent: z
        .string()
        .describe("The name of another agent in your subagent tree, as shown by list_agents."),
      message: z.string().describe("The message to deliver to the agent."),
    }),
    async execute(args, ctx) {
      const text = await dshSubagent.sendMessage(args.agent, args.message, ctx.callId);
      return ToolResultMessage.create({
        toolCallId: ctx.callId,
        toolName: ctx.toolName,
        content: [TextBlock.create({ text })],
      });
    },
  });
}

export function createListAgentsTool(dshSubagent: DshSubagentService) {
  return dshTool({
    name: "list_agents",
    description:
      "List your entire subagent tree: the root agent and all reachable continuable descendants, including yourself. Shared capacity reports running/limit; do not spawn more agents when capacity is limited. Rows carry names, descriptions, and status. A descendant's name is its path from the root, such as reviewer/checker. You can message any other agent in the subagent tree. running means it is working; inactive means no turn is executing; it does not indicate task completion, success, or failure. corrupt, unsupported, or unavailable means this row's own descendants could not be read; the row itself is still a member you can message. While you remain active, you will be notified when a direct child finishes; there is no need to keep checking its status. Use send_message to continue the conversation.",
    parameters: z.object({}),
    execute(_args, ctx) {
      return ToolResultMessage.create({
        toolCallId: ctx.callId,
        toolName: ctx.toolName,
        content: [TextBlock.create({ text: dshSubagent.listAgents() })],
      });
    },
  });
}

export function createWaitAgentTool(dshSubagent: DshSubagentService) {
  return dshTool({
    name: "wait_agent",
    description:
      "Wait for input at your next step, including agent messages, completion notifications, and user steering. Returns immediately if new input is pending. `timedOut: false` means new input is pending. Pending input is delivered to the model after code execution finishes.",
    parameters: z.object({
      timeout_ms: z
        .number()
        .int()
        .optional()
        .describe("Wait duration in milliseconds, from 10000 through 3600000. Defaults to 30000."),
    }),
    async execute(args, ctx) {
      const timedOut = await dshSubagent.waitForInput(
        args.timeout_ms,
        ctx.abortSignal,
        ctx.acceptRelease(),
      );
      return ToolResultMessage.create({
        toolCallId: ctx.callId,
        toolName: ctx.toolName,
        content: [TextBlock.create({ text: JSON.stringify({ timedOut }) })],
      });
    },
  });
}

export function createListSubagentModelsTool(llm: ModelProviderManager) {
  return dshTool({
    name: "list_subagent_models",
    description:
      "Inspect the routes available for explicit subagent model selection. No arguments: authorized providers. `provider`: that provider's authorized models. `provider` + `model`: that model and its reasoning efforts.",
    parameters: z.object({
      provider: z.string().optional().describe("Provider id from the no-argument listing."),
      model: z.string().optional().describe("Exact model id; requires provider."),
    }),
    execute(args, ctx) {
      const models = llm.models;
      if (!args.provider) {
        const providers = new Set(models.map((m) => m.provider));
        const text =
          providers.size === 0
            ? "(no LLM providers)"
            : [...providers].map((p) => `${p} — ${p}`).join("\n");
        return ToolResultMessage.create({
          toolCallId: ctx.callId,
          toolName: ctx.toolName,
          content: [TextBlock.create({ text })],
        });
      }
      const providerModels = models.filter((m) => m.provider === args.provider);
      if (!args.model) {
        const text =
          providerModels.length === 0
            ? `(no advertised models for ${args.provider})`
            : providerModels.map((m) => `${args.provider}/${m.id} — ${m.name}`).join("\n");
        return ToolResultMessage.create({
          toolCallId: ctx.callId,
          toolName: ctx.toolName,
          content: [TextBlock.create({ text })],
        });
      }
      const found = providerModels.find((m) => m.id === args.model);
      if (!found) {
        throw new Error(`Unknown model "${args.model}" for provider "${args.provider}".`);
      }
      const cap = found.get(ReasoningCapabilityField);
      const efforts = Array.isArray(cap?.supported)
        ? cap.supported.map((e) => (e === cap.default ? `${e} (default)` : e))
        : [];
      const effortText =
        efforts.length > 0 ? efforts.join("\n") : "(no advertised reasoning efforts)";
      return ToolResultMessage.create({
        toolCallId: ctx.callId,
        toolName: ctx.toolName,
        content: [
          TextBlock.create({
            text: `${found.provider}/${found.id} — ${found.name}\nReasoning efforts:\n${effortText}`,
          }),
        ],
      });
    },
  });
}
