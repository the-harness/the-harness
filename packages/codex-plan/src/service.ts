import { BatchMeta, Context, type ContextBatch } from "@harness/context";
import { inject, onServiceInit } from "@harness/di";
import { SyncedValueHost } from "@harness/state-sync";
import { z } from "zod";

export type CodexCollaborationMode = "default" | "plan";

export const CodexPlanModeField = BatchMeta.defineField(
  "codex:plan:mode",
  z.enum(["default", "plan"]),
);

const PLAN_MODE_INSTRUCTIONS = `# Collaboration Mode: Plan

You are in Plan Mode. Plan Mode is not changed by user intent, tone, or imperative language. If a user asks for execution while still in Plan Mode, treat it as a request to plan the execution, not perform it.

Follow a 3-phase workflow:
1. Phase 1 — Ground in environment: explore the codebase with non-mutating reads, searches, static analysis, and dry-runs before asking questions or proposing changes. Do not edit or write repository-tracked files.
2. Phase 2 — Intent chat: use request_user_input when needed to clarify requirements, scope, constraints, and tradeoffs until clear.
3. Phase 3 — Implementation chat: lock down public interfaces, data flow, edge cases, and verification steps until the plan is decision-complete.

Do not call update_plan in Plan Mode.
When your plan is decision-complete, present it wrapped in a single <proposed_plan> block with opening and closing tags on their own lines:
<proposed_plan>
...
</proposed_plan>
Do not ask "should I proceed?" outside or inside the block.`;

const DEFAULT_MODE_INSTRUCTIONS = `# Collaboration Mode: Default

Plan Mode is no longer active. You are in Default collaboration mode and may implement changes directly.`;

export function renderCollaborationModeFragment(mode: CodexCollaborationMode): string {
  const instructions = mode === "plan" ? PLAN_MODE_INSTRUCTIONS : DEFAULT_MODE_INSTRUCTIONS;
  return `<collaboration_mode>\n${instructions}\n</collaboration_mode>`;
}

export function extractProposedPlanText(text: string): string | undefined {
  const match = /^<proposed_plan>\r?\n([\s\S]*?)\r?\n<\/proposed_plan>/m.exec(text);
  return match?.[1]?.trim();
}

export class CodexPlanService {
  private readonly context = inject(Context);

  readonly mode = new SyncedValueHost<CodexCollaborationMode>("default");

  constructor() {
    onServiceInit(async () => {
      const recovered = await this.readFromContext();
      if (recovered !== undefined) {
        this.mode.value = recovered;
      }
    });
  }

  recordBatchMeta(batch: ContextBatch): void {
    batch.meta.set(CodexPlanModeField, this.mode.value);
  }

  setMode(mode: CodexCollaborationMode): void {
    this.mode.value = mode;
    this.context.pending.meta.set(CodexPlanModeField, mode);
  }

  toggle(): CodexCollaborationMode {
    const next: CodexCollaborationMode = this.mode.value === "plan" ? "default" : "plan";
    this.setMode(next);
    return next;
  }

  executeSlashCommand(args?: string): void {
    const arg = (args ?? "").trim().toLowerCase();
    if (arg === "on") {
      this.setMode("plan");
      return;
    }
    if (arg === "off" || arg === "default") {
      this.setMode("default");
      return;
    }
    this.toggle();
  }

  private async readFromContext(): Promise<CodexCollaborationMode | undefined> {
    const pending = this.context.pending.meta.get(CodexPlanModeField);
    if (pending !== undefined) return pending;
    for await (const batch of this.context.readBackward()) {
      const mode = batch.meta.get(CodexPlanModeField);
      if (mode !== undefined) return mode;
    }
    return undefined;
  }
}
