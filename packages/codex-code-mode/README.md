```ts
type CodexCodeModeToolMode = "code-mode" | "code-mode-only";

class CodexCodeModeToolCaller extends NestedToolCaller {
  readonly cellId?: string;
}

interface CodexCodeModeOptions {
  readonly mode?: CodexCodeModeToolMode; // "code-mode-only" hides nested tools from direct calls and keeps Harness tools direct when an executor is mounted
  readonly defaultExecYieldTimeMs?: number;
  readonly defaultWaitYieldTimeMs?: number;
  readonly defaultMaxOutputTokens?: number;
  readonly excludedTools?: readonly string[];
  readonly directOnlyTools?: readonly string[]; // tools omitted from the tools.* sandbox and still exposed directly under code-mode-only
  readonly toolSearch?: boolean; // whether to register the tool_search tool (default true)
  readonly isDeferredTool?: (tool: ToolDefinition) => boolean; // predicate for deferred tools (default none)
}

class CodexCodeModeService {
  readonly options: CodexCodeModeOptions;
  isModelTool(name: string): boolean; // checks direct visibility for the current mode and discovery state
  renderExecDescription(): string; // renders the exec tool description including TypeScript signatures of nested tools
  toolSearch(input: { readonly query: string; readonly limit?: number }, ctx: ToolExecutionContext): Promise<readonly ContentBlock[]>; // searches deferred or nested tools via BM25 and exposes them on demand
  exec(rawInput: string, ctx: ToolExecutionContext): Promise<readonly ContentBlock[]>; // parses // @exec: pragma and executes code in the QuickJS sandbox
  wait(input: { readonly cell_id: string; readonly yield_time_ms?: number; readonly max_tokens?: number; readonly terminate?: boolean }, ctx: ToolExecutionContext): Promise<readonly ContentBlock[]>; // inspects or terminates a running exec cell
}

// ./setups
const useCodexCodeModeServices: (options?: CodexCodeModeOptions) => void; // provides QuickJS runtime and CodexCodeModeService
const useCodexExecTool: () => void; // registers exec tool
const useCodexWaitTool: () => void; // registers wait tool
const useCodexToolSearchTool: () => void; // registers tool_search tool
const useCodexCodeModeToolExecuteHook: () => void; // classifies script failure and pending cell results on ToolCallService.hooks.execute
const useCodexCodeModePrepareMessagesHook: () => void; // filters deferred/non-model tool updates on ModelInput.hooks.build

// ./executor
type CodeModeApi = typeof codeMode; // typed RPC and stream handlers for QuickJS sessions
function useCodexCodeModeExecutor(invoke: WorkspaceToolHandler): void; // register QuickJS RPC and notifications in the current W session

// ./ui
const CodexCodeModeToolContribution: Component<{ readonly call: ToolCallBlock; readonly result?: ToolResultMessage; readonly status?: ToolCallStatus; readonly sessionId?: SessionId }>; // tool call card contribution for exec, wait, and tool_search

// ./workbench
const useCodexCodeModeWorkbench: () => void; // registers CodexCodeModeToolContribution into ChatToolCallSlot
```
