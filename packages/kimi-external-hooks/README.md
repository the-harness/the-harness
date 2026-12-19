```ts
type HookEventType =
  | "PreToolUse"
  | "PostToolUse"
  | "PostToolUseFailure"
  | "PermissionRequest"
  | "PermissionResult"
  | "UserPromptSubmit"
  | "UserPromptQueued"
  | "TurnStarted"
  | "Stop"
  | "StopFailure"
  | "Interrupt"
  | "SessionStart"
  | "SessionEnd"
  | "SessionHeartbeat"
  | "SubagentStart"
  | "SubagentStop"
  | "TaskStarted"
  | "PreCompact"
  | "PostCompact"
  | "Notification";

interface ExternalHookDef {
  readonly event: HookEventType;
  readonly matcher?: string;
  readonly command: string;
  readonly timeout?: number;
  readonly cwd?: string;
  readonly env?: Readonly<Record<string, string>>;
}

interface ExternalHookTriggerArgs {
  readonly matcherValue?: string;
  readonly inputData?: Readonly<Record<string, unknown>>;
  readonly signal?: AbortSignal;
  readonly cwd?: string;
  readonly sessionId?: string;
}

interface HookResult {
  readonly action: "allow" | "block";
  readonly message?: string;
  readonly reason?: string;
  readonly stdout?: string;
  readonly structuredOutput?: boolean;
}

interface HookBlockDecision {
  readonly block: true;
  readonly reason: string;
  readonly message?: string;
}

class KimiExternalHooksService {
  useHooks(source: ExternalHookSource): void; // registers external hooks in the current EffectScope and unregisters on dispose
  hasHooksFor(event: HookEventType): boolean;
  trigger(event: HookEventType, args?: ExternalHookTriggerArgs): Promise<readonly HookResult[]>;
  triggerBlock(event: HookEventType, args?: ExternalHookTriggerArgs): Promise<HookBlockDecision | undefined>;
}

const useKimiExternalSessionHooks: () => void; // triggers SessionStart and SessionEnd external hooks on scope dispose
const useKimiExternalToolExecuteHook: () => void; // registers PreToolUse / PostToolUse / PostToolUseFailure tool execution hooks
const useKimiExternalHandleOutputHook: () => void; // registers Stop external hook (blocks stopping to continue)
const useKimiExternalBatchMessagesHook: () => void; // registers UserPromptSubmit external hook
```
