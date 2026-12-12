```ts
type CodexCodeModeToolMode = "code-mode" | "code-mode-only";

class CodexCodeModeToolCaller extends NestedToolCaller {
  readonly cellId?: string;
}

interface CodexCodeModeOptions {
  readonly mode?: CodexCodeModeToolMode; // "code-mode" keeps direct tools; "code-mode-only" exposes only exec/wait to the model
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
  renderExecDescription(): string; // renders the exec tool description including TypeScript signatures of nested tools
  toolSearch(input: { readonly query: string; readonly limit?: number }, ctx: ToolExecutionContext): Promise<readonly ContentBlock[]>; // searches deferred or nested tools via BM25 and exposes them on demand
  exec(rawInput: string, ctx: ToolExecutionContext): Promise<readonly ContentBlock[]>; // parses // @exec: pragma and executes code in the QuickJS sandbox
  wait(input: { readonly cell_id: string; readonly yield_time_ms?: number; readonly max_tokens?: number; readonly terminate?: boolean }, ctx: ToolExecutionContext): Promise<readonly ContentBlock[]>; // inspects or terminates a running exec cell
}

// ./setups
const useCodexCodeMode: (options?: CodexCodeModeOptions) => void; // registers CodexQuickJsRuntimeService, CodexCodeModeService, and exec/wait/tool_search tools in the current EffectScope
```
