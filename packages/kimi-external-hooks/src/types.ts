import { z } from "zod";

export const HOOK_EVENT_TYPES = [
  "PreToolUse",
  "PostToolUse",
  "PostToolUseFailure",
  "PermissionRequest",
  "PermissionResult",
  "UserPromptSubmit",
  "UserPromptQueued",
  "TurnStarted",
  "Stop",
  "StopFailure",
  "Interrupt",
  "SessionStart",
  "SessionEnd",
  "SessionHeartbeat",
  "SubagentStart",
  "SubagentStop",
  "TaskStarted",
  "PreCompact",
  "PostCompact",
  "Notification",
] as const;

export type HookEventType = (typeof HOOK_EVENT_TYPES)[number];

export const DEFAULT_HOOK_TIMEOUT_SECONDS = 30;

export const HookDefSchema = z.strictObject({
  event: z.enum(HOOK_EVENT_TYPES),
  matcher: z.string().optional(),
  command: z.string().min(1),
  timeout: z.number().int().min(1).max(600).optional(),
});

export type HookDefConfig = z.infer<typeof HookDefSchema>;

export interface ExternalHookDef extends HookDefConfig {
  readonly cwd?: string;
  readonly env?: Readonly<Record<string, string>>;
}

export interface ExternalHookTriggerArgs {
  readonly matcherValue?: string;
  readonly inputData?: Readonly<Record<string, unknown>>;
  readonly signal?: AbortSignal;
  readonly cwd?: string;
  readonly sessionId?: string;
}

export interface HookResult {
  readonly action: "allow" | "block";
  readonly message?: string;
  readonly reason?: string;
  readonly stdout?: string;
  readonly structuredOutput?: boolean;
}

export interface HookBlockDecision {
  readonly block: true;
  readonly reason: string;
  readonly message?: string;
}
