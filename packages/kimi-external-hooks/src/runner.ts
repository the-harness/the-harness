import { spawn } from "node:child_process";
import { z } from "zod";
import {
  DEFAULT_HOOK_TIMEOUT_SECONDS,
  type ExternalHookDef,
  type ExternalHookTriggerArgs,
  type HookBlockDecision,
  type HookEventType,
  type HookResult,
} from "./types.ts";

const KILL_GRACE_MS = 100;

const coerceString = z
  .union([z.string(), z.number(), z.boolean(), z.bigint()])
  .transform((value) => String(value));

const HookJsonOutputSchema = z
  .object({
    message: coerceString.optional(),
    hookSpecificOutput: z
      .object({
        message: coerceString.optional(),
        permissionDecision: z.unknown().optional(),
        permissionDecisionReason: z.unknown().optional(),
      })
      .loose()
      .optional(),
  })
  .loose();

export function matchesHook(pattern: string | undefined, value: string): boolean {
  if (!pattern) return true;
  try {
    return new RegExp(pattern).test(value);
  } catch {
    return false;
  }
}

export function dedupeHooks(hooks: readonly ExternalHookDef[]): ExternalHookDef[] {
  const seen = new Set<string>();
  const result: ExternalHookDef[] = [];
  for (const hook of hooks) {
    const key = `${hook.cwd ?? ""}\0${hook.command}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(hook);
  }
  return result;
}

function camelToSnake(key: string): string {
  return key.replace(/([A-Z])/g, (char) => `_${char.toLowerCase()}`);
}

function buildInputPayload(event: HookEventType, args: ExternalHookTriggerArgs): string {
  const payload: Record<string, unknown> = {
    hook_event_name: event,
    session_id: args.sessionId ?? "",
    cwd: args.cwd ?? process.cwd(),
  };
  if (args.inputData) {
    for (const [key, value] of Object.entries(args.inputData)) {
      if (value !== undefined) payload[camelToSnake(key)] = value;
    }
  }
  return JSON.stringify(payload);
}

function parseExitZeroOutput(stdout: string): HookResult {
  const trimmed = stdout.trim();
  if (!trimmed) return { action: "allow", stdout };
  let rawJson: unknown;
  try {
    rawJson = JSON.parse(trimmed);
  } catch {
    return { action: "allow", stdout };
  }
  const parsed = HookJsonOutputSchema.safeParse(rawJson);
  if (!parsed.success) return { action: "allow", stdout };
  const data = parsed.data;
  const message = data.message ?? data.hookSpecificOutput?.message;
  if (data.hookSpecificOutput?.permissionDecision === "deny") {
    const reason =
      typeof data.hookSpecificOutput.permissionDecisionReason === "string"
        ? data.hookSpecificOutput.permissionDecisionReason
        : undefined;
    return { action: "block", message, reason, stdout, structuredOutput: true };
  }
  return { action: "allow", message, stdout, structuredOutput: true };
}

export async function runHookProcess(
  event: HookEventType,
  hook: ExternalHookDef,
  args: ExternalHookTriggerArgs,
): Promise<HookResult> {
  const timeoutMs = (hook.timeout ?? DEFAULT_HOOK_TIMEOUT_SECONDS) * 1000;
  const stdinJson = buildInputPayload(event, args);
  const cwd = hook.cwd ?? args.cwd ?? process.cwd();
  const env = hook.env ? { ...process.env, ...hook.env } : process.env;

  return new Promise<HookResult>((resolve) => {
    const child = spawn(hook.command, [], {
      shell: true,
      cwd,
      env,
      stdio: ["pipe", "pipe", "pipe"],
    });

    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let settled = false;
    let graceTimer: ReturnType<typeof setTimeout> | undefined;

    const killChild = () => {
      if (child.killed) return;
      child.kill("SIGTERM");
      graceTimer = setTimeout(() => {
        if (!settled) child.kill("SIGKILL");
      }, KILL_GRACE_MS);
    };

    const timeoutTimer = setTimeout(() => {
      timedOut = true;
      killChild();
    }, timeoutMs);

    const onAbort = () => killChild();
    args.signal?.addEventListener("abort", onAbort, { once: true });

    const cleanup = () => {
      clearTimeout(timeoutTimer);
      if (graceTimer) clearTimeout(graceTimer);
      args.signal?.removeEventListener("abort", onAbort);
    };

    child.stdout?.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });

    child.on("error", () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve({ action: "allow", stdout });
    });

    child.on("close", (exitCode) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (timedOut) {
        resolve({ action: "allow", stdout });
        return;
      }
      if (exitCode === 2) {
        const text = stderr.trim();
        resolve({
          action: "block",
          message: text || undefined,
          reason: text || undefined,
          stdout,
        });
        return;
      }
      if (exitCode === 0) {
        resolve(parseExitZeroOutput(stdout));
        return;
      }
      resolve({ action: "allow", stdout });
    });

    child.stdin?.end(stdinJson, "utf8");
  });
}

export function firstBlockDecision(
  event: HookEventType,
  results: readonly HookResult[],
): HookBlockDecision | undefined {
  for (const result of results) {
    if (result.action === "block") {
      return {
        block: true,
        reason: result.reason?.trim() || `Blocked by ${event} hook`,
        message: result.message?.trim() || undefined,
      };
    }
  }
  return undefined;
}
