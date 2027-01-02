import { Context } from "@harness/context";
import type { FsPath } from "@harness/fs";
import { TextBlock, ToolResultMessage } from "@harness/llm";
import type { SessionRuntimeManager } from "@harness/session-runtime";
import type { SubagentService } from "@harness/subagent";
import { ZodToolDefinition } from "@harness/tool-call";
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
  presetPath: z
    .string()
    .optional()
    .describe(
      "When creating a new agent, path to a TypeScript AgentPreset module (relative to cwd or absolute) to use instead of inheriting the caller's preset",
    ),
});

export interface CreateSubagentToolOptions {
  readonly resolvePresetPath?: (raw: string) => FsPath;
}

export function createSubagentTool(
  subagents: SubagentService,
  runtimes: SessionRuntimeManager,
  options?: CreateSubagentToolOptions,
) {
  return ZodToolDefinition.create({
    name: "subagent",
    description:
      "Delegate a task or send a message to another agent in the session. Provide 'name' to continue conversing with an existing agent or create one with that name; omit 'name' to create a new agent. Set 'fork' to true to fork the current context. Set 'presetPath' when creating a new agent to load a custom TypeScript AgentPreset module.",
    parameters: subagentParameters,
    async execute({ prompt, name, fork, presetPath }, { callId, toolName, abortSignal: signal }) {
      signal.throwIfAborted();

      let agent = name !== undefined ? subagents.get(name) : undefined;
      if (agent !== undefined && fork) {
        throw new Error(`agent '${agent.name}' already exists; cannot fork into it`);
      }
      if (agent !== undefined && presetPath !== undefined) {
        throw new Error(`agent '${agent.name}' already exists; cannot change its preset`);
      }
      if (agent === undefined) {
        let preset: FsPath | undefined;
        if (presetPath !== undefined) {
          if (!options?.resolvePresetPath) {
            throw new Error("presetPath is not supported without resolvePresetPath");
          }
          preset = options.resolvePresetPath(presetPath);
        }
        agent = await subagents.create({ name, fork, preset });
        // The fork ends with this call, whose result the caller has not produced yet.
        if (fork) {
          runtimes.scopeOf(agent.id)?.get(Context).pending.push(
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
      return ToolResultMessage.create({
        toolCallId: callId,
        toolName,
        content: [TextBlock.create({ text: reply ? `[${agent.name}]\n${reply}` : `[${agent.name}]` })],
      });
    },
  });
}
