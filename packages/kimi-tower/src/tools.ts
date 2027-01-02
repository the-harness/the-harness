import type { KimiSubagentId } from "@harness/kimi-subagent";
import { kimiTool } from "@harness/kimi-tools";
import { TextBlock, ToolResultMessage } from "@harness/llm";
import type { ToolCallService, ToolDefinition, ToolExecutionContext } from "@harness/tool-call";
import { z } from "zod";
import { CodexQuickJsRuntimeService } from "@harness/codex-quickjs-runtime";
import {
  runTowerSandbox,
  TOWER_EXEC_MAX_OPS,
  TOWER_EXEC_MAX_TIMEOUT_MS,
  TOWER_EXEC_TOOL_NAME,
} from "./sandbox.ts";
import type { KimiTowerService } from "./service.ts";

export const TowerInitToolInputSchema = z
  .object({
    base: z
      .string()
      .min(1)
      .optional()
      .describe(
        'Local branch that missions fork from and merge back into (e.g. "develop"). Defaults to the branch currently checked out in the main worktree.',
      ),
  })
  .strict();

export const TowerPlanToolInputSchema = z
  .object({
    missions: z
      .array(
        z
          .object({
            title: z
              .string()
              .describe(
                "Short mission title; becomes the branch/worktree slug. Printable ASCII English only.",
              ),
            scope: z
              .array(z.string())
              .min(1)
              .describe('Files/globs this mission may touch (e.g. "src/build/**").'),
            tasks: z.array(z.string()).optional().describe("Checklist items ticked off via TowerMission"),
            context: z.string().optional().describe("Verbatim key user sentences supplementing paraphrase"),
            deps: z.array(z.string()).optional().describe('Mission ids (e.g. "M1") that must merge first'),
            kind: z.enum(["build", "survey", "artifact"]).optional(),
          })
          .strict(),
      )
      .min(1),
  })
  .strict();

export const TowerMissionToolInputSchema = z
  .object({
    id: z.string().describe('Mission id (e.g. "M1")'),
    status: z
      .enum(["planned", "active", "completed", "blocked", "paused", "merged", "abandoned"])
      .optional(),
    note: z.string().optional().describe("Append a decision-log note"),
    blocker: z.string().optional().describe("Report a blocker (also sets status to blocked)"),
    clear_blockers: z.boolean().optional().describe("Clear all recorded blockers"),
    task_done: z.string().optional().describe("Mark the first open task containing this text as done"),
    task_drop: z.string().optional().describe("Mark the first open task containing this text as dropped"),
    task_drop_reason: z.string().optional().describe("Mandatory with task_drop"),
    scope: z.array(z.string()).optional().describe("Tower only: replace the mission scope globs"),
  })
  .strict();

export const TowerSpawnToolInputSchema = z
  .object({
    name: z.string().describe('Unique tower name for the agent (e.g. "agent-build")'),
    kind: z.enum(["worker", "reviewer"]).describe("workers execute a mission; reviewers review a branch"),
    model: z.string().optional().describe("Optional secondary model alias"),
    mission_id: z.string().optional().describe('Required for workers: mission id (e.g. "M1")'),
    review_target: z.string().optional().describe("Required for reviewers: branch to review"),
    instructions: z.string().optional().describe("Extra tower instructions appended to briefing"),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.kind === "worker" && (value.mission_id ?? "").trim().length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["mission_id"],
        message: "worker spawns require mission_id",
      });
    }
    if (value.kind === "reviewer" && (value.review_target ?? "").trim().length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["review_target"],
        message: "reviewer spawns require review_target",
      });
    }
  });

export const TowerSendToolInputSchema = z
  .object({
    to: z.string().describe('Recipient: a roster agent name, "tower", or "all"'),
    subject: z.string().describe("One-line subject"),
    body: z.string().describe("Full message body (markdown)"),
    scope: z.string().optional(),
    action: z.string().optional(),
    consent_ref: z.string().optional(),
  })
  .strict();

export const TowerInboxToolInputSchema = z
  .object({
    limit: z.number().int().positive().optional().describe("Max messages to return (default 20)"),
    include_read: z.boolean().optional().describe("Include previously acknowledged messages"),
  })
  .strict();

export const TowerCompleteToolInputSchema = z
  .object({
    report: z
      .string()
      .refine((v) => v.trim().length > 0, { message: "report must not be empty" })
      .describe("Full completion report for the tower"),
    key_artifacts: z.array(z.string()).optional().describe("Required for artifact missions"),
  })
  .strict();

export const TowerReviewToolInputSchema = z
  .object({
    target: z.string().describe("The branch to review"),
    status: z.string().regex(/^(clean|p[12]-\d+items)$/),
    merge: z.enum(["merge", "fix-then-merge", "hold"]),
    findings: z.string().describe('Full findings markdown; write "none" when clean'),
    checks: z.array(z.string()).optional(),
    decision: z.string().describe("Reasoning behind your verdict"),
    acceptance_tip: z.string().optional(),
  })
  .strict();

export const TowerFindingToolInputSchema = z
  .object({
    type: z.enum(["bug", "improve", "vuln", "idea"]),
    title: z.string(),
    severity: z.enum(["low", "medium", "high", "critical"]).optional(),
    summary: z.string(),
    location: z.string().optional(),
    details: z.string(),
    suggested_fix: z.string(),
  })
  .strict();

export const TowerStatusToolInputSchema = z
  .object({
    limit: z.number().int().positive().optional(),
  })
  .strict();

export const TowerRebaseToolInputSchema = z
  .object({
    mission: z.string().describe('Mission id (e.g. "M3")'),
  })
  .strict();

export const TowerMergeToolInputSchema = z
  .object({
    branch: z.string().describe('Mission branch to merge into base (e.g. "feat/vulkan-build")'),
  })
  .strict();

export const TowerTeardownToolInputSchema = z
  .object({
    force: z.boolean().optional(),
    exclude: z.array(z.string()).optional(),
    dry_run: z.boolean().optional(),
  })
  .strict();

export const TowerReadStateInputSchema = z
  .object({
    include_closed: z.boolean().optional(),
  })
  .strict();

export const TowerReadGateInputSchema = z
  .object({
    mission_id: z.string().min(1).optional(),
  })
  .strict();

export const TowerInboxAckInputSchema = z
  .object({
    message_ids: z.array(z.string().min(1)),
  })
  .strict();

export const TowerExecToolInputSchema = z
  .object({
    code: z.string().min(1).max(64_000),
    timeout_ms: z.number().int().min(1_000).max(TOWER_EXEC_MAX_TIMEOUT_MS).optional(),
  })
  .strict();

interface TowerActionOutcome {
  readonly ok: boolean;
  readonly detached?: boolean;
  readonly output: string;
  readonly fields: Readonly<Record<string, unknown>>;
}

interface TowerActionHandler {
  readonly schema: z.ZodType;
  readonly run: (args: never, ctx: ToolExecutionContext) => Promise<{
    readonly output: string;
    readonly detached?: boolean;
  }>;
}

const MAIN_READ_METHODS = ["status", "missions", "gate", "inbox.list", "inbox.ack"] as const;
const WORKER_READ_METHODS = ["status", "missions", "inbox.list", "inbox.ack"] as const;

const MAIN_ACTION_METHODS = [
  "init",
  "plan",
  "mission",
  "spawn",
  "send",
  "review",
  "finding",
  "rebase",
  "merge",
  "teardown",
] as const;

const WORKER_ACTION_METHODS = ["complete", "finding", "mission", "review", "send"] as const;

const TOWER_MAIN_EXEC_DESCRIPTION = `Run a JavaScript orchestration script in the Tower sandbox (main agent, Tower mode only). This is the ONLY tower tool: all planning, spawning, inbox routing, review, rebase, merge, and teardown go through the \`tower.*\` API below. Write \`async\` code with top-level \`await\` to batch operations, filter data, and control flow in one step. Intermediate results stay in the sandbox: ONLY \`console.log(...)\` output and the optional \`return\` value enter your context.

## Rules
- No file system, \`process\`, \`require\`, \`fetch\`, \`eval\`, or timers other than \`sleep(ms)\`.
- Budget: at most 64 \`tower.*\` calls per run, up to 500 stdout lines / 12,000 chars, 60s default (\`timeout_ms\` up to 120s).
- \`sleep(ms)\` is for short transient retries only (at most 5,000ms per call, 15,000ms cumulative without an intervening tower action). Never poll \`tower.status\` / \`tower.gate\` / \`tower.inbox.list\` in a loop waiting for workers.
- Action methods resolve to \`{ ok: boolean, output: string, fields, detached?: boolean }\` (they do not throw on operational refusals — check \`ok\`/\`output\`). Read failures, invalid arguments, and budget/timeout errors throw.

## Read API (no inbox-ack side effects)
- \`await tower.status(options?: { include_closed?: boolean })\`
- \`await tower.missions(options?: { include_closed?: boolean })\`
- \`await tower.gate(options?: { mission_id?: string })\`
- \`await tower.inbox.list(options?: { limit?: number, include_read?: boolean })\`
- \`await tower.inbox.ack(input: { message_ids: string[] })\` → \`{ remaining: number }\`

## Action API
- \`await tower.init(options?: { base?: string })\`
- \`await tower.plan(input: { missions: Array<{ title: string, scope: string[], tasks?: string[], context?: string, deps?: string[], kind?: "build" | "survey" | "artifact" }> })\`
- \`await tower.spawn(input: { name: string, kind: "worker" | "reviewer", model?: string, mission_id?: string, review_target?: string, instructions?: string })\`
- \`await tower.review(input: { target: string, status: "clean" | "p1-Nitems" | "p2-Nitems", merge: "merge" | "fix-then-merge" | "hold", findings: string, checks?: string[], decision: string, acceptance_tip?: string })\`
- \`await tower.merge(input: { branch: string })\`
- \`await tower.rebase(input: { mission: string })\`
- \`await tower.mission(input: { id: string, status?: "planned" | "active" | "completed" | "blocked" | "paused" | "merged" | "abandoned", note?: string, blocker?: string, clear_blockers?: boolean, task_done?: string, task_drop?: string, task_drop_reason?: string, scope?: string[] })\`
- \`await tower.send(input: { to: string, subject: string, body: string, scope?: string, action?: string, consent_ref?: string })\`
- \`await tower.finding(input: { type: "bug" | "improve" | "vuln" | "idea", title: string, severity?: "low" | "medium" | "high" | "critical", summary: string, location?: string, details: string, suggested_fix: string })\`
- \`await tower.teardown(input?: { force?: boolean, exclude?: string[], dry_run?: boolean })\``;

const TOWER_WORKER_EXEC_DESCRIPTION = `Run a JavaScript script in the Tower worker sandbox. This is the ONLY tower protocol tool: use \`tower.*\` inside it for inbox, mission updates, findings, messages, reviews, and completion — never create or edit files under \`.tower/comms/\` by hand. Top-level \`await\` is supported. ONLY \`console.log(...)\` output and the optional \`return\` value enter your context.

## Rules
- No file system, \`process\`, \`require\`, \`fetch\`, \`eval\`, or timers other than \`sleep(ms)\`. Budget: 64 \`tower.*\` calls per run, 60s default (\`timeout_ms\` up to 120s).
- Action methods resolve to \`{ ok: boolean, output: string, fields }\` (check \`ok\`/\`output\` instead of catching operational refusals). Read failures and invalid arguments throw.

## Read API (no inbox-ack side effects)
- \`await tower.status(options?: { include_closed?: boolean })\`
- \`await tower.missions(options?: { include_closed?: boolean })\`
- \`await tower.inbox.list(options?: { limit?: number, include_read?: boolean })\`
- \`await tower.inbox.ack(input: { message_ids: string[] })\` → \`{ remaining: number }\`

## Action API
- \`await tower.mission(input: { id: string, status?: "planned" | "active" | "completed" | "blocked" | "paused" | "merged" | "abandoned", note?: string, blocker?: string, clear_blockers?: boolean, task_done?: string, task_drop?: string, task_drop_reason?: string })\`
- \`await tower.send(input: { to: string, subject: string, body: string, scope?: string, action?: string, consent_ref?: string })\`
- \`await tower.finding(input: { type: "bug" | "improve" | "vuln" | "idea", title: string, severity?: "low" | "medium" | "high" | "critical", summary: string, location?: string, details: string, suggested_fix: string })\`
- \`await tower.review(input: { target: string, status: "clean" | "p1-Nitems" | "p2-Nitems", merge: "merge" | "fix-then-merge" | "hold", findings: string, checks?: string[], decision: string })\`
- \`await tower.complete(input: { report: string, key_artifacts?: string[] })\``;

function textResult(ctx: ToolExecutionContext, text: string) {
  return ToolResultMessage.create({
    toolCallId: ctx.callId,
    toolName: ctx.toolName,
    content: [TextBlock.create({ text })],
  });
}

function parseTowerInput<T>(method: string, schema: z.ZodType<T>, input: unknown): T {
  const parsed = schema.safeParse(input ?? {});
  if (!parsed.success) {
    const detail = parsed.error.issues
      .map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`)
      .join("; ");
    throw new TypeError(`invalid arguments for tower.${method}: ${detail}`);
  }
  return parsed.data;
}

function buildActionHandlers(
  tower: KimiTowerService,
  callerAgentId?: KimiSubagentId,
): Record<string, TowerActionHandler> {
  const caller = () => tower.getCallerIdentity(callerAgentId);

  return {
    init: {
      schema: TowerInitToolInputSchema,
      async run(args: z.infer<typeof TowerInitToolInputSchema>) {
        if (!caller().isTower) throw new Error("Only the control tower may call tower.init.");
        if (!tower.isActive.value) throw new Error("Tower mode is off. Ask the user to run /tower on.");
        const store = await tower.getStore();
        const text = await store.init({ base: args.base, sessionId: tower.sessionId });
        await tower.refreshStatus();
        return { output: text };
      },
    },
    plan: {
      schema: TowerPlanToolInputSchema,
      async run(args: z.infer<typeof TowerPlanToolInputSchema>) {
        if (!caller().isTower) throw new Error("Only the control tower may call tower.plan.");
        const store = await tower.getStore();
        const text = await store.plan(args.missions);
        await tower.refreshStatus();
        return { output: text };
      },
    },
    mission: {
      schema: TowerMissionToolInputSchema,
      async run(args: z.infer<typeof TowerMissionToolInputSchema>) {
        const store = await tower.getStore();
        const text = await store.patchMission(caller(), args);
        await tower.refreshStatus();
        return { output: text };
      },
    },
    spawn: {
      schema: TowerSpawnToolInputSchema,
      async run(args: z.infer<typeof TowerSpawnToolInputSchema>, ctx: ToolExecutionContext) {
        if (!caller().isTower) throw new Error("Only the control tower may call tower.spawn.");
        const text = await tower.spawnRosterAgent({
          name: args.name,
          kind: args.kind,
          missionId: args.mission_id,
          reviewTarget: args.review_target,
          model: args.model,
          instructions: args.instructions,
          parentToolCallId: ctx.callId,
        });
        return { output: text, detached: true };
      },
    },
    send: {
      schema: TowerSendToolInputSchema,
      async run(args: z.infer<typeof TowerSendToolInputSchema>) {
        const identity = caller();
        const store = await tower.getStore();
        const res = await store.sendInbox({
          from: identity.name,
          to: args.to,
          subject: args.subject,
          body: args.body,
          scope: args.scope,
          action: args.action,
          consentRef: args.consent_ref,
          sessionId: tower.sessionId,
          callerAgentId,
        });
        const delivery = await tower.notifyRecipient(args.to, identity.name, args.subject);
        return {
          output: `Message stored: ${res.item.file} (to=${args.to}, delivery=${delivery})${res.recoveredState ? "\nNote: recovered minimal state after state loss." : ""}`,
        };
      },
    },
    complete: {
      schema: TowerCompleteToolInputSchema,
      async run(args: z.infer<typeof TowerCompleteToolInputSchema>) {
        const store = await tower.getStore();
        const text = await store.completeMission(caller(), {
          report: args.report,
          keyArtifacts: args.key_artifacts,
          sessionId: tower.sessionId,
        });
        await tower.refreshStatus();
        return { output: text };
      },
    },
    review: {
      schema: TowerReviewToolInputSchema,
      async run(args: z.infer<typeof TowerReviewToolInputSchema>) {
        const store = await tower.getStore();
        const text = await store.submitReview(caller(), {
          target: args.target,
          status: args.status,
          merge: args.merge,
          findings: args.findings,
          checks: args.checks,
          decision: args.decision,
          acceptanceTip: args.acceptance_tip,
        });
        await tower.refreshStatus();
        return { output: text };
      },
    },
    finding: {
      schema: TowerFindingToolInputSchema,
      async run(args: z.infer<typeof TowerFindingToolInputSchema>) {
        const store = await tower.getStore();
        const text = await store.fileFinding(caller().name, {
          type: args.type,
          title: args.title,
          severity: args.severity,
          summary: args.summary,
          location: args.location,
          details: args.details,
          suggestedFix: args.suggested_fix,
        });
        await tower.refreshStatus();
        return { output: text };
      },
    },
    rebase: {
      schema: TowerRebaseToolInputSchema,
      async run(args: z.infer<typeof TowerRebaseToolInputSchema>) {
        if (!caller().isTower) throw new Error("Only the control tower may call tower.rebase.");
        const store = await tower.getStore();
        const text = await store.rebaseMission(args.mission, (id) => tower.workerStatus(id));
        await tower.refreshStatus();
        return { output: text };
      },
    },
    merge: {
      schema: TowerMergeToolInputSchema,
      async run(args: z.infer<typeof TowerMergeToolInputSchema>) {
        if (!caller().isTower) throw new Error("Only the control tower may call tower.merge.");
        const store = await tower.getStore();
        const text = await store.mergeBranch(args.branch, (id) => tower.workerStatus(id));
        await tower.refreshStatus();
        return { output: text };
      },
    },
    teardown: {
      schema: TowerTeardownToolInputSchema,
      async run(args: z.infer<typeof TowerTeardownToolInputSchema>) {
        if (!caller().isTower) throw new Error("Only the control tower may call tower.teardown.");
        const store = await tower.getStore();
        const text = await store.teardown(
          { force: args.force, exclude: args.exclude, dryRun: args.dry_run },
          (id) => tower.isAgentBusy(id),
        );
        await tower.refreshStatus();
        return { output: text };
      },
    },
  };
}

function buildTowerExecTool(
  tower: KimiTowerService,
  runtime: CodexQuickJsRuntimeService,
  callerAgentId?: KimiSubagentId,
): ToolDefinition {
  const isWorker = callerAgentId !== undefined;
  const readMethods: readonly string[] = isWorker ? WORKER_READ_METHODS : MAIN_READ_METHODS;
  const actionMethods: readonly string[] = isWorker ? WORKER_ACTION_METHODS : MAIN_ACTION_METHODS;
  const allowedMethods = [...readMethods, ...actionMethods];
  const handlers = buildActionHandlers(tower, callerAgentId);

  return kimiTool({
    name: TOWER_EXEC_TOOL_NAME,
    description: isWorker ? TOWER_WORKER_EXEC_DESCRIPTION : TOWER_MAIN_EXEC_DESCRIPTION,
    parameters: TowerExecToolInputSchema,
    async execute(args, ctx) {
      if (!isWorker && !tower.isActive.value) {
        throw new Error("Tower mode is off. Ask the user to run /tower on.");
      }

      let ops = 0;
      const dispatch = async (method: string, input: unknown): Promise<unknown> => {
        ops += 1;
        if (ops > TOWER_EXEC_MAX_OPS) {
          throw new Error(
            `tower exec exceeded the operation budget (${String(TOWER_EXEC_MAX_OPS)} calls)`,
          );
        }

        if (readMethods.includes(method)) {
          const caller = tower.getCallerIdentity(callerAgentId).name;
          const store = await tower.getStore();
          if (method === "status") {
            const options = parseTowerInput(method, TowerReadStateInputSchema, input);
            return store.readStructuredStatus({
              callerName: caller,
              active: isWorker ? true : tower.isActive.value,
              includeClosed: options.include_closed,
              getWorkerStatus: (id) => tower.workerStatus(id),
            });
          }
          if (method === "missions") {
            const options = parseTowerInput(method, TowerReadStateInputSchema, input);
            return store.readStructuredMissions({
              callerName: caller,
              includeClosed: options.include_closed,
            });
          }
          if (method === "gate") {
            if (isWorker) throw new Error("tower.gate is only available to the main agent");
            const options = parseTowerInput(method, TowerReadGateInputSchema, input);
            return store.readStructuredGate({
              missionId: options.mission_id,
              getWorkerStatus: (id) => tower.workerStatus(id),
            });
          }
          if (method === "inbox.list") {
            const options = parseTowerInput(method, TowerInboxToolInputSchema, input);
            return store.listInbox(caller, {
              limit: options.limit,
              includeRead: options.include_read,
            });
          }
          if (method === "inbox.ack") {
            const options = parseTowerInput(method, TowerInboxAckInputSchema, input);
            return store.ackInbox(caller, options.message_ids);
          }
        }

        if (actionMethods.includes(method)) {
          const handler = handlers[method];
          if (!handler) {
            throw new Error(`unknown or disallowed tower api method: ${method}`);
          }
          const payload = parseTowerInput(method, handler.schema, input);
          try {
            const res = await handler.run(payload as never, ctx);
            const outcome: TowerActionOutcome = {
              ok: true,
              ...(res.detached ? { detached: true } : {}),
              output: res.output,
              fields: {},
            };
            return outcome;
          } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            const outcome: TowerActionOutcome = {
              ok: false,
              output: message,
              fields: {},
            };
            return outcome;
          }
        }

        throw new Error(`unknown or disallowed tower api method: ${method}`);
      };

      const result = await runTowerSandbox({
        runtime,
        code: args.code,
        methods: allowedMethods,
        dispatch,
        timeoutMs: args.timeout_ms,
        signal: ctx.signal,
      });

      if (result.isError) {
        throw new Error(result.output);
      }
      return textResult(ctx, result.output);
    },
  });
}

export function registerTowerMainTools(
  tower: KimiTowerService,
  toolCall: ToolCallService,
  runtime: CodexQuickJsRuntimeService = new CodexQuickJsRuntimeService(),
): void {
  toolCall.useTool(buildTowerExecTool(tower, runtime));
}

export function registerTowerWorkerTools(
  tower: KimiTowerService,
  toolCall: ToolCallService,
  workerAgentId: KimiSubagentId,
  runtime: CodexQuickJsRuntimeService = new CodexQuickJsRuntimeService(),
): void {
  toolCall.useTool(buildTowerExecTool(tower, runtime, workerAgentId));
}
