```ts
class CodexWorkspaceTools {
  constructor(options?: ExecSessionStoreOptions); // provide once per execution target before registering tools
  readonly options: ExecSessionStoreOptions; // shared by direct and nested commands
  readonly execCommand: ToolDefinition;
  readonly writeStdin: ToolDefinition;
  readonly applyPatch: ToolDefinition;
  readonly viewImage: ToolDefinition;
  has(tool: ToolDefinition): boolean; // checks tool identity against this workspace
  canNest(tool: ToolDefinition): boolean; // also checks the selected model's image capability
}

// ./setups
const useExecCommandTool: () => void; // registers exec_command in the current EffectScope
const useWriteStdinTool: () => void; // registers write_stdin in the current EffectScope
const useViewImageTool: (options?: CodexToolsOptions) => void; // registers view_image in the current EffectScope
const useUpdatePlanTool: () => void; // registers update_plan in the current EffectScope
const useRequestUserInputTool: () => void; // registers request_user_input in the current EffectScope
const useWebSearchTool: () => void; // registers web_search in the current EffectScope
const useApplyPatchTool: () => void; // registers apply_patch in the current EffectScope

// .
class ExecJob extends Job<number, void> {
  readonly id: number;
  readonly cmd: string;
  readonly cwd: string;
  readonly shell: string | undefined;
  readonly login: boolean; // default true, runs <shell> -lc
  readonly tty: boolean; // accepted as a parameter only; process always uses pipes without allocating a PTY
  readonly exitCode: number | null;
  readonly lastUsedAt: number;
  constructor(id: number, cmd: string, cwd: string, options?: ExecJobOptions);
  write(chars: string, signal?: AbortSignal): Promise<boolean>; // writes stdin; "\u0003" sends SIGINT; returns false for closed stdin; rejects on failure, cancellation, or a concurrent write; a prefix may already be delivered
  collect(yieldTimeMs: number, options?: ExecCollectOptions): Promise<string>; // waits up to yieldTimeMs or process exit and renders incremental output; yields foreground automatically if still running
}

class ExecSessionStore {
  constructor(jobService: JobService, cwdService: CwdService, applyPatch: CodexApplyPatchService, options?: ExecSessionStoreOptions); // requires an active EffectScope; terminates this store's processes on scope dispose
  execCommand(args: ExecCommandArgs, context?: ExecRequestContext): Promise<string>; // defaults to cwd when workdir is omitted or empty
  writeStdin(args: WriteStdinArgs, context?: ExecRequestContext): Promise<string>; // session_id from exec_command output; interrupted writes reject with possible partial input and leave the session pollable
}

interface CodexToolsOptions {
  readonly updatePlan?: boolean; // default false
  readonly viewImage?: boolean; // default true
  readonly webSearch?: boolean; // default true
  readonly maxOutputTokens?: number; // default 10000
  readonly backgroundTerminalMaxTimeoutMs?: number; // default 300000
  readonly registerApplyPatchTool?: boolean; // default false; registers JSON-form apply_patch tool
}

interface ExecJobOptions {
  readonly shell?: string; // overrides $SHELL
  readonly login?: boolean; // default true
  readonly tty?: boolean; // recorded only
}

interface ExecCollectOptions {
  readonly signal?: AbortSignal;
  readonly steerSignal?: AbortSignal; // releases collection, preserving the process
  readonly reportOutput?: (delta: string) => void; // streaming incremental output
  readonly maxOutputTokens?: number; // default 10000
}

interface ExecRequestContext {
  readonly signal?: AbortSignal;
  readonly steerSignal?: AbortSignal; // releases collection, preserving the process
  readonly reportOutput?: (delta: string) => void;
}

interface ExecSessionStoreOptions {
  readonly maxOutputTokens?: number; // default 10000
  readonly backgroundTerminalMaxTimeoutMs?: number; // default 300000
}

// ./executor
type WorkspaceToolHandler = (name: string, args: unknown, signal: AbortSignal, options?: ExecSessionStoreOptions) => Promise<unknown>;
type CodexWorkspace = Omit<ReturnType<typeof codexWorkspace>, "invoke">; // RPC and stream contract for direct calls
function useCodexWorkspace(): WorkspaceToolHandler; // register W handlers and return their in-process dispatcher
```
