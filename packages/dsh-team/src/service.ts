import { isAbsolute } from "node:path";
import { Context, ContextState } from "@harness/context";
import { inject, optionalInject } from "@harness/di";
import { DshSubagentService } from "@harness/dsh-subagent";
import { SessionManager } from "@harness/session-manager";
import { SessionRuntimeManager } from "@harness/session-runtime";
import { computed, type ComputedRef } from "reactivity";
import { z } from "zod";

const StoredTaskSchema = z.object({
  id: z.string(),
  revision: z.number(),
  subject: z.string(),
  description: z.string(),
  status: z.enum(["pending", "in_progress", "completed", "deleted"]),
  owner: z.string().optional(),
  blockedBy: z.array(z.string()),
  writeScopes: z.array(z.string()),
});

const PersistedDshTeamStateSchema = z.object({
  enabled: z.boolean(),
  nextId: z.number(),
  tasks: z.array(StoredTaskSchema),
});

export const DshTeamStateField = ContextState.defineField("dsh:team:state", PersistedDshTeamStateSchema);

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
  private readonly sessions = optionalInject(SessionManager);
  private readonly runtimes = optionalInject(SessionRuntimeManager);
  private readonly defaultEnabled: boolean;

  readonly enabled: ComputedRef<boolean>;

  constructor(defaultEnabled = false) {
    this.defaultEnabled = defaultEnabled;
    this.enabled = computed(() => this.readBoardState(this).enabled);
  }

  private boardOwner(): DshTeamService {
    if (!this.subagents || !this.sessions) return this;
    const rootId = this.subagents.rootId();
    if (rootId === this.context.id) return this;
    const bareId = rootId.startsWith("session:") ? rootId.slice("session:".length) : rootId;
    return (
      this.runtimes?.scopeOf(rootId)?.getOptional(DshTeamService) ??
      this.runtimes?.scopeOf(bareId)?.getOptional(DshTeamService) ??
      this
    );
  }

  private readBoardState(board: DshTeamService): z.infer<typeof PersistedDshTeamStateSchema> {
    return (
      board.context.state.get(DshTeamStateField) ?? {
        enabled: board.defaultEnabled,
        nextId: 1,
        tasks: [],
      }
    );
  }

  private writeBoardState(
    board: DshTeamService,
    state: z.infer<typeof PersistedDshTeamStateSchema>,
  ): void {
    board.context.state.set(DshTeamStateField, state);
  }

  private taskMap(board: DshTeamService): Map<string, StoredTask> {
    const map = new Map<string, StoredTask>();
    for (const task of this.readBoardState(board).tasks) {
      map.set(task.id, {
        ...task,
        blockedBy: [...task.blockedBy],
        writeScopes: [...task.writeScopes],
      });
    }
    return map;
  }

  get tasksSnapshot(): readonly StoredTask[] {
    return this.readBoardState(this.boardOwner()).tasks;
  }

  get isEnabled(): boolean {
    return this.boardOwner().enabled.value;
  }

  setEnabled(value: boolean): void {
    const board = this.boardOwner();
    const cur = this.readBoardState(board);
    this.writeBoardState(board, { ...cur, enabled: value });
  }

  createTask(input: CreateTeamTaskInput): NamedTaskView {
    const board = this.boardOwner();
    const cur = this.readBoardState(board);
    const tasks = this.taskMap(board);
    if (tasks.size >= MAX_TEAM_TASKS) {
      throw new Error(`Shared task board limit (${MAX_TEAM_TASKS}) reached.`);
    }
    const writeScopes = validateWriteScopes(input.writeScopes ?? []);
    const blockedBy = validateBlockers(tasks, input.blockedBy ?? []);
    const id = String(cur.nextId);
    const stored: StoredTask = {
      id,
      revision: 1,
      subject: input.subject,
      description: input.description,
      status: "pending",
      blockedBy,
      writeScopes,
    };
    tasks.set(id, stored);
    this.writeBoardState(board, {
      enabled: cur.enabled,
      nextId: cur.nextId + 1,
      tasks: [...tasks.values()],
    });
    return toView(tasks, stored);
  }

  getTask(taskId: string): NamedTaskView {
    const board = this.boardOwner();
    const tasks = this.taskMap(board);
    const task = tasks.get(taskId);
    if (!task) throw new Error(`Task "${taskId}" not found.`);
    return toView(tasks, task);
  }

  listTasks(filter: ListTeamTasksFilter = {}): {
    readonly tasks: NamedTaskView[];
    readonly nextCursor?: number;
  } {
    if (filter.owner !== undefined && filter.unowned !== undefined) {
      throw new Error("owner cannot be combined with unowned.");
    }
    const board = this.boardOwner();
    const tasks = this.taskMap(board);
    const all = [...tasks.values()]
      .filter((t) => t.status !== "deleted")
      .map((t) => toView(tasks, t))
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
    const cur = this.readBoardState(board);
    const tasks = this.taskMap(board);
    const task = tasks.get(input.taskId);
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
        task.blockedBy = validateBlockers(tasks, input.blockedBy ?? [], task.id);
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
    this.writeBoardState(board, {
      enabled: cur.enabled,
      nextId: cur.nextId,
      tasks: [...tasks.values()],
    });
    return toView(tasks, task);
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
