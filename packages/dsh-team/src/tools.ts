import type { DshSubagentService } from "@harness/dsh-subagent";
import { type DshSpillService, dshTool } from "@harness/dsh-tools";
import { TextBlock, ToolResultMessage } from "@harness/llm";
import { z } from "zod";
import type { DshTeamService } from "./service.ts";

export function createTeamTaskCreateTool(
  team: DshTeamService,
  spill: DshSpillService | undefined,
) {
  return dshTool({
    name: "team_task_create",
    spill,
    description: "Create one unowned pending task on the shared Team task board.",
    parameters: z.object({
      subject: z.string().describe("Concise task title."),
      description: z.string().describe("Complete task details and acceptance criteria."),
      blocked_by: z
        .array(z.string())
        .optional()
        .describe("Task ids that must complete first."),
      write_scopes: z
        .array(z.string())
        .optional()
        .describe(
          'Advisory file or directory prefixes relative to the workspace root; no absolute paths or ".." segments. Omit or pass [] if no workspace files will be modified.',
        ),
    }),
    execute(args, ctx) {
      const view = team.createTask({
        subject: args.subject,
        description: args.description,
        blockedBy: args.blocked_by,
        writeScopes: args.write_scopes,
      });
      return ToolResultMessage.create({
        toolCallId: ctx.callId,
        toolName: ctx.toolName,
        content: [TextBlock.create({ text: JSON.stringify(view) })],
      });
    },
  });
}

export function createTeamTaskListTool(
  team: DshTeamService,
  spill: DshSpillService | undefined,
) {
  return dshTool({
    name: "team_task_list",
    spill,
    description:
      "List shared tasks, including readiness, owner, revision, blockers, and write-scope warnings.",
    parameters: z.object({
      status: z
        .enum(["pending", "in_progress", "completed"])
        .optional()
        .describe("Optional exact status filter."),
      owner: z
        .string()
        .optional()
        .describe("Optional owner agent name filter; cannot be combined with unowned."),
      unowned: z
        .boolean()
        .optional()
        .describe("Filter tasks by whether they have no owner; cannot be combined with owner."),
      ready: z.boolean().optional().describe("Optional readiness filter."),
      cursor: z.number().int().optional().describe("Zero-based result offset. Defaults to 0."),
      limit: z
        .number()
        .int()
        .optional()
        .describe("Number of rows, 1 through 100. Defaults to 50."),
    }),
    execute(args, ctx) {
      const result = team.listTasks({
        status: args.status,
        owner: args.owner,
        unowned: args.unowned,
        ready: args.ready,
        cursor: args.cursor,
        limit: args.limit,
      });
      return ToolResultMessage.create({
        toolCallId: ctx.callId,
        toolName: ctx.toolName,
        content: [TextBlock.create({ text: JSON.stringify(result) })],
      });
    },
  });
}

export function createTeamTaskGetTool(
  team: DshTeamService,
  spill: DshSpillService | undefined,
) {
  return dshTool({
    name: "team_task_get",
    spill,
    description: "Read the complete latest value of one shared task before changing or executing it.",
    parameters: z.object({
      task_id: z.string().describe("Shared task id."),
    }),
    execute(args, ctx) {
      const view = team.getTask(args.task_id);
      return ToolResultMessage.create({
        toolCallId: ctx.callId,
        toolName: ctx.toolName,
        content: [TextBlock.create({ text: JSON.stringify(view) })],
      });
    },
  });
}

export function createTeamTaskUpdateTool(
  team: DshTeamService,
  subagents: DshSubagentService | undefined,
  spill: DshSpillService | undefined,
) {
  const actor = () => subagents?.selfName() ?? "lead";
  const isRoot = () => !(subagents?.isSubagent ?? false);

  return dshTool({
    name: "team_task_update",
    spill,
    description:
      "Compare-and-set a shared task action using the latest revision from team_task_get or team_task_list.",
    parameters: z.object({
      task_id: z.string().describe("Shared task id."),
      expected_revision: z
        .number()
        .int()
        .describe("Current task revision used as the CAS precondition."),
      action: z
        .enum([
          "claim",
          "release",
          "edit",
          "set_dependencies",
          "complete",
          "reopen",
          "reassign",
          "delete",
        ])
        .describe("Task transition to apply."),
      subject: z.string().optional().describe("Replacement title for edit."),
      description: z.string().optional().describe("Replacement details for edit."),
      blocked_by: z
        .array(z.string())
        .optional()
        .describe("Complete blocker list for set_dependencies."),
      write_scopes: z
        .array(z.string())
        .optional()
        .describe(
          "Replacement workspace-relative write scopes for edit. Omit to keep current scopes; [] clears them.",
        ),
      owner: z
        .string()
        .optional()
        .describe(
          "Agent name of the root or any continuable descendant for root-only reassign; omit to unassign.",
        ),
    }),
    execute(args, ctx) {
      const view = team.updateTask({
        taskId: args.task_id,
        expectedRevision: args.expected_revision,
        action: args.action,
        actor: actor(),
        isRoot: isRoot(),
        subject: args.subject,
        description: args.description,
        blockedBy: args.blocked_by,
        writeScopes: args.write_scopes,
        owner: args.owner,
      });
      return ToolResultMessage.create({
        toolCallId: ctx.callId,
        toolName: ctx.toolName,
        content: [TextBlock.create({ text: JSON.stringify(view) })],
      });
    },
  });
}
