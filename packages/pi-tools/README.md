```ts
const useReadTool: () => void; // Register read tool in current EffectScope
const useWriteTool: () => void; // Register write tool in current EffectScope
const useEditTool: () => void; // Register edit tool in current EffectScope
const useBashTool: (sessionId?: string) => void; // Register bash tool in current EffectScope
createBashExecutor(sessionId?: string): (command: string, options: BashExecutionOptions) => Promise<BashExecutionResult> // Execute command in current scope's working directory, defaulting to Context ID
const useGrepTool: () => void; // Register grep tool in current EffectScope
const useFindTool: () => void; // Register find tool in current EffectScope
const useLsTool: () => void; // Register ls tool in current EffectScope
const usePiExecutorTargets: (setup: () => void) => void; // Run Pi tool setup across active ExecutorTargets with @harness/pi-tools/executor loaded
const usePiExecutorTools: () => void; // Register read/write/edit/bash/grep/find/ls across active ExecutorTargets
function executeRead(fs: FsService, cwd: OsFsPath, input: { readonly path: string; readonly offset?: number; readonly limit?: number }, signal?: AbortSignal): Promise<readonly ContentBlock[]>;
function executeWrite(fs: FsService, cwd: OsFsPath, input: { readonly path: string; readonly content: string }, signal?: AbortSignal): Promise<readonly ContentBlock[]>;
function executeEdit(fs: FsService, cwd: OsFsPath, input: { readonly path: string; readonly edits: ReadonlyArray<{ readonly oldText: string; readonly newText: string }> }, signal?: AbortSignal): Promise<readonly ContentBlock[]>;
function executeGrep(fs: FsService, cwd: OsFsPath, input: Record<string, unknown>, signal?: AbortSignal): Promise<readonly ContentBlock[]>;
function executeFind(fs: FsService, cwd: OsFsPath, input: Record<string, unknown>, signal?: AbortSignal): Promise<readonly ContentBlock[]>;
function executeLs(fs: FsService, cwd: OsFsPath, input: Record<string, unknown>, signal?: AbortSignal): Promise<readonly ContentBlock[]>;
function runLocalBash(command: string, cwd: string, options: LocalBashOptions): Promise<LocalBashResult>;
function buildPiBashEnv(sessionId: string): Record<string, string>;

interface BashExecutionOptions {
  readonly signal: AbortSignal;
  readonly reportOutput?: (delta: string) => void;
  readonly timeout?: number; // seconds
  readonly shellPath?: string;
  readonly operations?: BashOperations;
}

// Extensible interface: provides low-level Bash execution
interface BashOperations {
  exec(
    command: string,
    cwd: string,
    options: {
      readonly onData: (data: Buffer) => void;
      readonly signal: AbortSignal;
      readonly timeout?: number;
    },
  ): Promise<{ exitCode: number | null }>;
}

interface BashExecutionResult {
  readonly output: string;
  readonly exitCode: number | undefined;
  readonly cancelled: boolean;
  readonly timedOut: boolean;
  readonly truncated: boolean;
  readonly fullOutputPath?: string;
  readonly truncationNotice?: string;
}
```

```ts
// @harness/pi-tools/executor
function piBash(cwd: string);
function setup(): void; // Register pi-bash Stream handlers per W session

// @harness/pi-tools/ui: tool call card components
ReadTool / EditTool / WriteTool / BashTool / GrepTool / FindTool / LsTool; // Dedicated tool views
ToolCallView; // Fallback view for tools without a dedicated view (e.g. MCP tools), showing tool name, target, and output

// @harness/pi-tools/workbench
function usePiToolsWorkbench(): void; // Register pi-tools cards into ChatToolCallSlot
```
