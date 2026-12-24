export type CodexQuickJsOutputItem =
  | { readonly type: "text"; readonly text: string }
  | {
      readonly type: "image";
      readonly mimeType: string;
      readonly data: string;
      readonly detail?: "auto" | "low" | "high" | "original";
    }
  | { readonly type: "audio"; readonly mimeType: string; readonly data: string };

export interface CodexQuickJsToolMetadata {
  readonly name: string;
  readonly description?: string;
  readonly signature?: string;
}

export type CodexQuickJsToolHandler = (
  name: string,
  args: unknown,
  signal: AbortSignal,
) => Promise<unknown>;

export interface CodexQuickJsExecuteOptions {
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

export interface CodexQuickJsWaitOptions {
  readonly yieldTimeMs?: number;
  readonly terminate?: boolean;
  readonly signal?: AbortSignal;
}

export type CodexQuickJsCellStatus = "completed" | "failed" | "running" | "terminated";

export interface CodexQuickJsCellResult {
  readonly cellId: string;
  readonly status: CodexQuickJsCellStatus;
  readonly outputs: readonly CodexQuickJsOutputItem[];
  readonly error?: string;
}
