import { Context } from "@harness/context";
import { TextBlock, ToolResultMessage } from "@harness/llm";
import type { SessionManager } from "@harness/session-manager";
import type { SubagentService } from "@harness/subagent";
import { functionTool } from "@harness/tool-call";
import { z } from "zod";

export const subagentParameters = z.object({
  prompt: z.string().describe("Task instructions or message to send to the agent"),
  name: z
    .string()
    .optional()
    .describe("Agent name to create or continue conversing with. Omit to auto-generate"),
  fork: z
    .boolean()
    .optional()
    .describe(
      "When creating a new agent, fork the caller's current context instead of starting empty",
    ),
});

export function createSubagentTool(subagents: SubagentService, sessions: SessionManager) {
  return functionTool({
    name: "subagent",
    description:
      "Delegate a task or send a message to another agent in the session. Provide 'name' to continue conversing with an existing agent or create one with that name; omit 'name' to create a new agent. Set 'fork' to true to fork the current context.",
    parameters: subagentParameters,
    async execute({ prompt, name, fork }, { callId, abortSignal: signal }) {
      signal.throwIfAborted();

      let agent = name !== undefined ? subagents.get(name) : undefined;
      if (agent !== undefined && fork) {
        throw new Error(`agent '${agent.name}' already exists; cannot fork into it`);
      }
      if (agent === undefined) {
        agent = await subagents.create({ name, fork });
        // The fork ends with this call, whose result the caller has not produced yet.
        if (fork) {
          sessions.sessions.get(agent.id)?.scope.get(Context).pending.messages.push(
            ToolResultMessage.create({
              toolCallId: callId,
              toolName: "subagent",
              content: [TextBlock.create({ text: "Context forked to subagent." })],
              isError: false,
            }),
          );
        }
      }

      const reply = await subagents.send(agent, prompt, signal);
      return [TextBlock.create({ text: reply ? `[${agent.name}]\n${reply}` : `[${agent.name}]` })];
    },
  });
}
