import { TextBlock } from "@harness/llm";
import { functionTool, NestedToolCaller } from "@harness/tool-call";
import { z } from "zod";
import * as text from "./instructions.ts";
import type { CodexMultiAgentService } from "./service.ts";

const json = (value: unknown) => [TextBlock.create({ text: JSON.stringify(value) })];
const empty = () => [TextBlock.create({ text: "" })];

export function createSpawnAgentTool(multiAgent: CodexMultiAgentService) {
  return functionTool({
    name: "spawn_agent",
    description: text.spawnAgentDescription(multiAgent.describeModels()),
    parameters: z.object({
      task_name: z
        .string()
        .describe("Task name for the new agent. Use lowercase letters, digits, and underscores."),
      message: z.string().describe("Initial plain-text task for the new agent."),
      fork_turns: z
        .string()
        .optional()
        .describe(
          "Parent history to inherit. Defaults to `all`; use `none` to start without parent history. Only `all` and `none` are supported.",
        ),
      fork_context: z
        .boolean()
        .optional()
        .describe("Unsupported in MultiAgentV2; use `fork_turns` instead."),
      agent_type: z.string().optional().describe("Optional agent role/type."),
      model: z
        .string()
        .optional()
        .describe("Model override for the new agent. Omit unless an explicit override is needed."),
      reasoning_effort: z
        .string()
        .optional()
        .describe(
          "Reasoning effort override for the new agent. Omit to inherit the parent effort.",
        ),
    }),
    async execute(args, { callId, caller }) {
      const visibleCallId = caller instanceof NestedToolCaller ? caller.parentCallId : callId;
      return json(await multiAgent.spawnAgent(args, visibleCallId));
    },
  });
}

export function createCodexSendMessageTool(multiAgent: CodexMultiAgentService) {
  return functionTool({
    name: "send_message",
    description: text.SEND_MESSAGE_DESCRIPTION,
    parameters: z.object({
      target: z.string().describe("Relative or canonical task name to message (from spawn_agent)."),
      message: z.string().describe("Message text to queue on the target agent."),
    }),
    async execute({ target, message }) {
      await multiAgent.sendMessage(target, message);
      return empty();
    },
  });
}

export function createFollowupTaskTool(multiAgent: CodexMultiAgentService) {
  return functionTool({
    name: "followup_task",
    description: text.FOLLOWUP_TASK_DESCRIPTION,
    parameters: z.object({
      target: z
        .string()
        .describe(
          "Agent id or canonical task name to send a follow-up task to (from spawn_agent).",
        ),
      message: z.string().describe("Message text to send to the target agent."),
    }),
    async execute({ target, message }) {
      await multiAgent.followupTask(target, message);
      return empty();
    },
  });
}

export function createCodexWaitAgentTool(multiAgent: CodexMultiAgentService) {
  return functionTool({
    name: "wait_agent",
    description: text.WAIT_AGENT_DESCRIPTION,
    parameters: z.object({
      timeout_ms: z
        .number()
        .optional()
        .describe("Timeout in milliseconds. Defaults to 30000, min 10000, max 3600000."),
    }),
    async execute({ timeout_ms }, { abortSignal: signal, acceptRelease }) {
      return json(await multiAgent.waitAgent(timeout_ms, signal, acceptRelease()));
    },
  });
}

export function createInterruptAgentTool(multiAgent: CodexMultiAgentService) {
  return functionTool({
    name: "interrupt_agent",
    description: text.INTERRUPT_AGENT_DESCRIPTION,
    parameters: z.object({
      target: z
        .string()
        .describe("Agent id or canonical task name to interrupt (from spawn_agent)."),
    }),
    async execute({ target }) {
      return json(await multiAgent.interruptAgent(target));
    },
  });
}

export function createCodexListAgentsTool(multiAgent: CodexMultiAgentService) {
  return functionTool({
    name: "list_agents",
    description: text.LIST_AGENTS_DESCRIPTION,
    parameters: z.object({
      path_prefix: z
        .string()
        .optional()
        .describe(
          "Task-path prefix filter without a trailing slash. Omit to list all live agents.",
        ),
    }),
    async execute({ path_prefix }) {
      return json(await multiAgent.listAgents(path_prefix));
    },
  });
}
