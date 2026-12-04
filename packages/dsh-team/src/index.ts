import { isAbsolute } from "node:path";
import { Context } from "@harness/context";
import { createDescriptor, inject, optionalInject, useServices } from "@harness/di";
import { DshSubagentService } from "@harness/dsh-subagent";
import { DshSpillService, dshTool } from "@harness/dsh-tools";
import { TextBlock } from "@harness/llm";
import { SessionManager } from "@harness/session-manager";
import { BuiltinSlashCommand, SlashCommandRegistry } from "@harness/slash-commands";
import { ToolCallService } from "@harness/tool-call";
import {
  effectScope,
  onScopeDispose,
  shallowRef,
  watchEffect,
  type EffectScope,
  type ShallowRef,
} from "reactivity";
import { z } from "zod";

export const MAX_TEAM_TASKS = 256;

export const TEAM_POLICY_TEXT = `Agent Teams is available in this session.

The Team Lead and all teammates share the same working directory and filesystem. Edits are immediately visible to every member. Split write work into disjoint scopes, record expected write scopes on shared tasks, and use task dependencies when work must be ordered. Write-scope overlap is advisory, not a lock.

Use the names returned by subagent, subagent_fork, or list_agents as owner when assigning or filtering shared tasks. The root can reassign tasks to itself or any continuable descendant; other agents claim ready tasks themselves. Shared-task workflow is list, get, claim with the current revision, perform the work, then complete. Task readiness never starts an owner. The root agent must wait for required teammates before giving the final answer.

Task changes do not end wait_agent calls, add inbox messages, or start idle agents. Use send_message when another agent needs to act on a task.`;

export const TEAM_POLICY_RETIREMENT =
  "The shared task board is no longer available. Its instructions no longer apply.";

export type TeamTaskStatus = "pending" | "in_progress" | "completed" | "deleted";

export interface NamedTaskView {
  readonly id: string;
  readonly revision: number;
  readonly subject: string;
  readonly description: string;
  readonly status: TeamTaskStatus;
  readonly owner?: string;
  readonly blockedBy: string[];
  readonly writeScopes: string[];
  readonly ready: boolean;
  readonly writeScopeWarnings: string[];
}

interface StoredTask {
  readonly id: string;
  revision: number;
  subject: string;
  description: string;
  status: TeamTaskStatus;
  owner?: string;
  blockedBy: string[];
  writeScopes: string[];
}

export interface CreateTeamTaskInput {
  readonly subject: string;
  readonly description: string;
  readonly blockedBy?: readonly string[];
  readonly writeScopes?: readonly string[];
}

export interface ListTeamTasksFilter {
  readonly status?: "pending" | "in_progress" | "completed";
  readonly owner?: string;
  readonly unowned?: boolean;
  readonly ready?: boolean;
  readonly cursor?: number;
  readonly limit?: number;
}

export interface UpdateTeamTaskInput {
  readonly taskId: string;
  readonly expectedRevision: number;
  readonly action:
    | "claim"
    | "release"
    | "edit"
    | "set_dependencies"
    | "complete"
    | "reopen"
    | "reassign"
    | "delete";
  readonly actor: string;
  readonly isRoot: boolean;
  readonly subject?: string;
  readonly description?: string;
  readonly blockedBy?: readonly string[];
  readonly writeScopes?: readonly string[];
  readonly owner?: string;
}

export class DshTeamService {
  private readonly context = inject(Context);
  private readonly subagents = optionalInject(DshSubagentService);
  private readonly sessions = inject(SessionManager);

  readonly enabled: ShallowRef<boolean>;
  private readonly tasks = new Map<string, StoredTask>();
  private nextId = 1;

  constructor(defaultEnabled = false) {
    this.enabled = shallowRef(defaultEnabled);
  }

  private boardOwner(): DshTeamService {
    if (!this.subagents) return this;
    const rootId = this.subagents.rootId();
    if (rootId === this.context.id) return this;
    return this.sessions.get(rootId)?.get(DshTeamService) ?? this;
  }

  get isEnabled(): boolean {
    return this.boardOwner().enabled.value;
  }

  setEnabled(value: boolean): void {
    this.boardOwner().enabled.value = value;
  }

  createTask(input: CreateTeamTaskInput): NamedTaskView {
    const board = this.boardOwner();
    if (board.tasks.size >= MAX_TEAM_TASKS) {
      throw new Error(`Shared task board limit (${MAX_TEAM_TASKS}) reached.`);
    }
    const writeScopes = validateWriteScopes(input.writeScopes ?? []);
    const blockedBy = validateBlockers(board.tasks, input.blockedBy ?? []);
    const id = String(board.nextId++);
    const stored: StoredTask = {
      id,
      revision: 1,
      subject: input.subject,
      description: input.description,
      status: "pending",
      blockedBy,
      writeScopes,
    };
    board.tasks.set(id, stored);
    return toView(board.tasks, stored);
  }

  getTask(taskId: string): NamedTaskView {
    const board = this.boardOwner();
    const task = board.tasks.get(taskId);
    if (!task) throw new Error(`Task "${taskId}" not found.`);
    return toView(board.tasks, task);
  }

  listTasks(filter: ListTeamTasksFilter = {}): {
    readonly tasks: NamedTaskView[];
    readonly nextCursor?: number;
  } {
    if (filter.owner !== undefined && filter.unowned !== undefined) {
      throw new Error("owner cannot be combined with unowned.");
    }
    const board = this.boardOwner();
    const all = [...board.tasks.values()]
      .filter((t) => t.status !== "deleted")
      .map((t) => toView(board.tasks, t))
      .filter((view) => {
        if (filter.status !== undefined && view.status !== filter.status) return false;
        if (filter.owner !== undefined && view.owner !== filter.owner) return false;
        if (filter.unowned === true && view.owner !== undefined) return false;
        if (filter.unowned === false && view.owner === undefined) return false;
        if (filter.ready !== undefined && view.ready !== filter.ready) return false;
        return true;
      });

    const cursor = Math.max(0, filter.cursor ?? 0);
    const limit = Math.min(100, Math.max(1, filter.limit ?? 50));
    const page = all.slice(cursor, cursor + limit);
    const nextCursor = cursor + limit < all.length ? cursor + limit : undefined;
    return {
      tasks: page,
      nextCursor,
    };
  }

  updateTask(input: UpdateTeamTaskInput): NamedTaskView {
    const board = this.boardOwner();
    const task = board.tasks.get(input.taskId);
    if (!task) throw new Error(`Task "${input.taskId}" not found.`);
    if (task.revision !== input.expectedRevision) {
      throw new Error(
        `Revision conflict for task "${input.taskId}": expected ${input.expectedRevision}, actual ${task.revision}.`,
      );
    }

    switch (input.action) {
      case "claim":
        if (task.status !== "pending") {
          throw new Error(`Cannot claim task "${task.id}" in status "${task.status}".`);
        }
        task.owner = input.actor;
        task.status = "in_progress";
        break;
      case "release":
        if (task.owner !== input.actor && !input.isRoot) {
          throw new Error(`Only the owner or root can release task "${task.id}".`);
        }
        task.owner = undefined;
        if (task.status === "in_progress") task.status = "pending";
        break;
      case "edit":
        if (input.subject !== undefined) task.subject = input.subject;
        if (input.description !== undefined) task.description = input.description;
        if (input.writeScopes !== undefined) {
          task.writeScopes = validateWriteScopes(input.writeScopes);
        }
        break;
      case "set_dependencies":
        task.blockedBy = validateBlockers(board.tasks, input.blockedBy ?? [], task.id);
        break;
      case "complete":
        if (task.status === "deleted") {
          throw new Error(`Cannot complete deleted task "${task.id}".`);
        }
        task.status = "completed";
        break;
      case "reopen":
        if (task.status !== "completed") {
          throw new Error(`Cannot reopen task "${task.id}" in status "${task.status}".`);
        }
        task.status = "pending";
        break;
      case "reassign":
        if (!input.isRoot) {
          throw new Error("Only the root agent can reassign tasks.");
        }
        task.owner = input.owner;
        break;
      case "delete":
        task.status = "deleted";
        break;
    }

    task.revision += 1;
    return toView(board.tasks, task);
  }
}

function validateWriteScopes(scopes: readonly string[]): string[] {
  const result: string[] = [];
  for (const raw of scopes) {
    const normalized = raw.replaceAll("\\", "/").replace(/^\.\//, "");
    if (!normalized) continue;
    if (isAbsolute(normalized) || normalized.split("/").includes("..")) {
      throw new Error(`Invalid write scope "${raw}": must be relative with no ".." segments.`);
    }
    result.push(normalized);
  }
  return result;
}

function validateBlockers(
  tasks: ReadonlyMap<string, StoredTask>,
  blockedBy: readonly string[],
  selfId?: string,
): string[] {
  const out: string[] = [];
  for (const id of blockedBy) {
    if (id === selfId) throw new Error("A task cannot block itself.");
    if (!tasks.has(id)) throw new Error(`Blocker task "${id}" not found.`);
    if (!out.includes(id)) out.push(id);
  }
  return out;
}

function scopesOverlap(a: string, b: string): boolean {
  const normA = a.replace(/\/+$/, "");
  const normB = b.replace(/\/+$/, "");
  return (
    normA === normB ||
    normA.startsWith(`${normB}/`) ||
    normB.startsWith(`${normA}/`)
  );
}

function toView(tasks: ReadonlyMap<string, StoredTask>, task: StoredTask): NamedTaskView {
  const ready =
    task.status === "pending" &&
    task.blockedBy.every((id) => tasks.get(id)?.status === "completed");

  const warnings: string[] = [];
  if (task.status !== "completed" && task.status !== "deleted" && task.writeScopes.length > 0) {
    for (const other of tasks.values()) {
      if (other.id === task.id || other.status === "completed" || other.status === "deleted") {
        continue;
      }
      for (const sA of task.writeScopes) {
        for (const sB of other.writeScopes) {
          if (scopesOverlap(sA, sB)) {
            warnings.push(`Overlaps with task ${other.id} (${other.subject}) on "${sB}"`);
          }
        }
      }
    }
  }

  return {
    id: task.id,
    revision: task.revision,
    subject: task.subject,
    description: task.description,
    status: task.status,
    owner: task.owner,
    blockedBy: [...task.blockedBy],
    writeScopes: [...task.writeScopes],
    ready,
    writeScopeWarnings: warnings,
  };
}

export function useDshTeam(options: { readonly defaultEnabled?: boolean } = {}): void {
  useServices([createDescriptor(DshTeamService, options.defaultEnabled ?? false)]);
  const team = inject(DshTeamService);
  const subagents = optionalInject(DshSubagentService);
  const toolCall = inject(ToolCallService);
  const spill = optionalInject(DshSpillService);
  const slashRegistry = optionalInject(SlashCommandRegistry);

  if (slashRegistry) {
    const command = Object.assign(new BuiltinSlashCommand(), {
      name: "team",
      description: "Enable or disable Agent Teams shared task board (on|off)",
      argumentHint: "[on|off]",
      execute(args?: string) {
        const arg = (args ?? "").trim().toLowerCase();
        if (arg === "off") {
          team.setEnabled(false);
        } else if (arg === "on" || arg === "") {
          team.setEnabled(!team.isEnabled);
        }
      },
    });
    slashRegistry.hooks.collect.use((list, next) => [...next(list), command]);
  }

  let toolsScope: EffectScope | undefined;
  onScopeDispose(() => {
    toolsScope?.stop();
    toolsScope = undefined;
  });
  watchEffect(() => {
    const active = team.isEnabled;
    if (active && !toolsScope) {
      toolsScope = effectScope();
      toolsScope.run(() => {
        registerTeamTools(toolCall, team, subagents, spill);
      });
    } else if (!active && toolsScope) {
      toolsScope.stop();
      toolsScope = undefined;
    }
  });
}

function registerTeamTools(
  toolCall: ToolCallService,
  team: DshTeamService,
  subagents: DshSubagentService | undefined,
  spill: DshSpillService | undefined,
): void {
  const actor = () => subagents?.selfName() ?? "lead";
  const isRoot = () => !(subagents?.isSubagent ?? false);

  toolCall.useTool(
    dshTool({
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
      execute(args) {
        const view = team.createTask({
          subject: args.subject,
          description: args.description,
          blockedBy: args.blocked_by,
          writeScopes: args.write_scopes,
        });
        return [TextBlock.create({ text: JSON.stringify(view) })];
      },
    }),
  );

  toolCall.useTool(
    dshTool({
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
      execute(args) {
        const result = team.listTasks({
          status: args.status,
          owner: args.owner,
          unowned: args.unowned,
          ready: args.ready,
          cursor: args.cursor,
          limit: args.limit,
        });
        return [TextBlock.create({ text: JSON.stringify(result) })];
      },
    }),
  );

  toolCall.useTool(
    dshTool({
      name: "team_task_get",
      spill,
      description: "Read the complete latest value of one shared task before changing or executing it.",
      parameters: z.object({
        task_id: z.string().describe("Shared task id."),
      }),
      execute(args) {
        const view = team.getTask(args.task_id);
        return [TextBlock.create({ text: JSON.stringify(view) })];
      },
    }),
  );

  toolCall.useTool(
    dshTool({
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
      execute(args) {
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
        return [TextBlock.create({ text: JSON.stringify(view) })];
      },
    }),
  );
}
