import type { KimiSubagentId } from "@harness/kimi-subagent";
import { kimiTool } from "@harness/kimi-tools";
import { TextBlock } from "@harness/llm";
import type { ToolCallService, ToolDefinition } from "@harness/tool-call";
import { z } from "zod";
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

function textResult(text: string) {
  return [TextBlock.create({ text })];
}

function buildTowerToolSet(
  tower: KimiTowerService,
  callerAgentId?: KimiSubagentId,
): Record<string, ToolDefinition> {
  const caller = () => tower.getCallerIdentity(callerAgentId);

  return {
    TowerInit: kimiTool({
      name: "TowerInit",
      description: "Initialize a tower multi-agent workspace in the current repository.",
      parameters: TowerInitToolInputSchema,
      async execute(args) {
        if (!caller().isTower) throw new Error("Only the control tower may call TowerInit.");
        if (!tower.isActive.value) throw new Error("Tower mode is off. Ask the user to run /tower on.");
        const store = await tower.getStore();
        const text = await store.init({ base: args.base, sessionId: tower.sessionId });
        await tower.refreshStatus();
        return textResult(text);
      },
    }),

    TowerPlan: kimiTool({
      name: "TowerPlan",
      description:
        "Split the tower goal into missions (M1, M2, ...) with isolated branches and worktrees.",
      parameters: TowerPlanToolInputSchema,
      async execute(args) {
        if (!caller().isTower) throw new Error("Only the control tower may call TowerPlan.");
        const store = await tower.getStore();
        const text = await store.plan(args.missions);
        await tower.refreshStatus();
        return textResult(text);
      },
    }),

    TowerMission: kimiTool({
      name: "TowerMission",
      description: "Read or update a tower mission (tasks, notes, blockers, status, scope).",
      parameters: TowerMissionToolInputSchema,
      async execute(args) {
        const store = await tower.getStore();
        const text = await store.patchMission(caller(), args);
        await tower.refreshStatus();
        return textResult(text);
      },
    }),

    TowerSpawn: kimiTool({
      name: "TowerSpawn",
      description:
        "Spawn a tower worker or reviewer as a background subagent and register it in the tower roster.",
      parameters: TowerSpawnToolInputSchema,
      async execute(args, ctx) {
        if (!caller().isTower) throw new Error("Only the control tower may call TowerSpawn.");
        const text = await tower.spawnRosterAgent({
          name: args.name,
          kind: args.kind,
          missionId: args.mission_id,
          reviewTarget: args.review_target,
          model: args.model,
          instructions: args.instructions,
          parentToolCallId: ctx.callId,
        });
        return textResult(text);
      },
    }),

    TowerSend: kimiTool({
      name: "TowerSend",
      description: 'Send an inbox message to a roster agent, "tower", or "all".',
      parameters: TowerSendToolInputSchema,
      async execute(args) {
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
        return textResult(
          `Message stored: ${res.item.file} (to=${args.to}, delivery=${delivery})${res.recoveredState ? "\nNote: recovered minimal state after state loss." : ""}`,
        );
      },
    }),

    TowerInbox: kimiTool({
      name: "TowerInbox",
      description: "Read your tower inbox messages (newest first) and acknowledge returned items.",
      parameters: TowerInboxToolInputSchema,
      async execute(args) {
        const identity = caller();
        const store = await tower.getStore();
        const res = await store.readInbox(identity.name, {
          limit: args.limit,
          includeRead: args.include_read,
        });
        await tower.refreshStatus();
        if (res.items.length === 0) {
          return textResult(`No messages returned. Remaining unread: ${String(res.remainingUnread)}`);
        }
        const formatted = res.items
          .map(
            (item) =>
              `[${item.sentAt}] from=${item.from} to=${item.to} subject=${item.subject}\n${item.body}`,
          )
          .join("\n---\n");
        return textResult(`${formatted}\n\nRemaining unread: ${String(res.remainingUnread)}`);
      },
    }),

    TowerComplete: kimiTool({
      name: "TowerComplete",
      description:
        "Complete the mission owned by the calling tower worker and notify the control tower.",
      parameters: TowerCompleteToolInputSchema,
      async execute(args) {
        const store = await tower.getStore();
        const text = await store.completeMission(caller(), {
          report: args.report,
          keyArtifacts: args.key_artifacts,
          sessionId: tower.sessionId,
        });
        await tower.refreshStatus();
        return textResult(text);
      },
    }),

    TowerReview: kimiTool({
      name: "TowerReview",
      description: "Submit a review verdict for a branch or record tower artifact acceptance.",
      parameters: TowerReviewToolInputSchema,
      async execute(args) {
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
        return textResult(text);
      },
    }),

    TowerFinding: kimiTool({
      name: "TowerFinding",
      description: "File a structured finding outside your mission scope into .tower/comms/findings/.",
      parameters: TowerFindingToolInputSchema,
      async execute(args) {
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
        return textResult(text);
      },
    }),

    TowerStatus: kimiTool({
      name: "TowerStatus",
      description: "Show the tower dashboard (missions, roster, merge gate, inbox, activity log).",
      parameters: TowerStatusToolInputSchema,
      async execute(args) {
        const store = await tower.getStore();
        const text = await store.readStatus(
          caller().name,
          tower.isActive.value,
          args.limit ?? 20,
          (id) => tower.workerStatus(id),
        );
        return textResult(text);
      },
    }),

    TowerRebase: kimiTool({
      name: "TowerRebase",
      description: "Rebase a mission branch onto the current base branch inside its worktree.",
      parameters: TowerRebaseToolInputSchema,
      async execute(args) {
        if (!caller().isTower) throw new Error("Only the control tower may call TowerRebase.");
        const store = await tower.getStore();
        const text = await store.rebaseMission(args.mission, (id) => tower.workerStatus(id));
        await tower.refreshStatus();
        return textResult(text);
      },
    }),

    TowerMerge: kimiTool({
      name: "TowerMerge",
      description: "Merge a completed, reviewed mission branch into the base branch (--no-ff).",
      parameters: TowerMergeToolInputSchema,
      async execute(args) {
        if (!caller().isTower) throw new Error("Only the control tower may call TowerMerge.");
        const store = await tower.getStore();
        const text = await store.mergeBranch(args.branch, (id) => tower.workerStatus(id));
        await tower.refreshStatus();
        return textResult(text);
      },
    }),

    TowerTeardown: kimiTool({
      name: "TowerTeardown",
      description: "Remove mission worktrees once missions are merged or abandoned.",
      parameters: TowerTeardownToolInputSchema,
      async execute(args) {
        if (!caller().isTower) throw new Error("Only the control tower may call TowerTeardown.");
        const store = await tower.getStore();
        const text = await store.teardown(
          { force: args.force, exclude: args.exclude, dryRun: args.dry_run },
          (id) => tower.isAgentBusy(id),
        );
        await tower.refreshStatus();
        return textResult(text);
      },
    }),
  };
}

const MAIN_TOOL_NAMES = [
  "TowerInit",
  "TowerPlan",
  "TowerMission",
  "TowerSpawn",
  "TowerSend",
  "TowerInbox",
  "TowerReview",
  "TowerFinding",
  "TowerStatus",
  "TowerRebase",
  "TowerMerge",
  "TowerTeardown",
] as const;

const WORKER_TOOL_NAMES = [
  "TowerComplete",
  "TowerFinding",
  "TowerInbox",
  "TowerMission",
  "TowerReview",
  "TowerSend",
  "TowerStatus",
] as const;

export function registerTowerMainTools(tower: KimiTowerService, toolCall: ToolCallService): void {
  const tools = buildTowerToolSet(tower);
  for (const name of MAIN_TOOL_NAMES) {
    toolCall.useTool(tools[name]!);
  }
}

export function registerTowerWorkerTools(
  tower: KimiTowerService,
  toolCall: ToolCallService,
  workerAgentId: KimiSubagentId,
): void {
  const tools = buildTowerToolSet(tower, workerAgentId);
  for (const name of WORKER_TOOL_NAMES) {
    toolCall.useTool(tools[name]!);
  }
}
