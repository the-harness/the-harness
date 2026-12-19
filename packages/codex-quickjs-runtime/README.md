```ts
type CodexQuickJsOutputItem =
  | { readonly type: "text"; readonly text: string }
  | { readonly type: "image"; readonly mimeType: string; readonly data: string; readonly detail?: "auto" | "low" | "high" | "original" }
  | { readonly type: "audio"; readonly mimeType: string; readonly data: string };

type CodexQuickJsToolHandler = (name: string, args: unknown, signal: AbortSignal) => Promise<unknown>;

interface CodexQuickJsToolMetadata {
  readonly name: string;
  readonly description?: string;
  readonly signature?: string;
}

interface CodexQuickJsExecuteOptions {
  readonly code: string;
  readonly tools?: readonly CodexQuickJsToolMetadata[];
  readonly onToolCall?: CodexQuickJsToolHandler;
  readonly onNotify?: (text: string) => void;
  readonly yieldTimeMs?: number;
  readonly timeoutMs?: number;
  readonly memoryLimitBytes?: number;
  readonly maxStackSizeBytes?: number;
  readonly signal?: AbortSignal;
  readonly observeSignal?: AbortSignal;
}

interface CodexQuickJsWaitOptions {
  readonly yieldTimeMs?: number;
  readonly terminate?: boolean;
  readonly signal?: AbortSignal;
  readonly observeSignal?: AbortSignal;
}

interface CodexQuickJsCellResult {
  readonly cellId: string;
  readonly status: "completed" | "failed" | "running" | "terminated";
  readonly outputs: readonly CodexQuickJsOutputItem[];
  readonly error?: string;
}

class CodexQuickJsRuntimeService {
  execute(options: CodexQuickJsExecuteOptions): Promise<CodexQuickJsCellResult>; // executes a Codex code_mode script in an isolated QuickJS-WASM sandbox, yielding with status "running" on timeout
  wait(cellId: string, options?: CodexQuickJsWaitOptions): Promise<CodexQuickJsCellResult>; // observes incremental output of a running cell or forcefully terminates it
  listActiveCellIds(): readonly string[];
}
```
