```ts
class AddToolMessage extends ContentMessage {
  readonly tool: ToolDeclaration;
}

class RemoveToolMessage extends ContentMessage {
  readonly toolName: string;
}

class ToolsContextBreakdownItem extends ContextUsageBreakdownItem {} // variant "core:tool-call:tools-context-breakdown"

interface ToolOutputChunk {
  readonly callId: ToolCallId;
  readonly delta: string;
}

// Extensible interface: register tool call hooks in EffectScope
interface ToolCallHooks {
  readonly streamOutput: HookSlot<ToolOutputChunk>; // Handle incremental output produced during tool execution
  readonly execute: HookSlot<ToolCallInput, Promise<ToolResultMessage>>; // Wrap argument validation and single invocation
}

// Extensible variants: tool call callers
abstract class ToolCallCaller extends ExtensibleVariants {}
class DirectToolCaller extends ToolCallCaller {}
class NestedToolCaller extends ToolCallCaller {
  readonly parentCallId: ToolCallId;
}

interface ToolCallInput {
  readonly call: ToolCallBlock;
  readonly abortSignal: AbortSignal;
  readonly steerSignal: AbortSignal;
  readonly caller: ToolCallCaller;
}

interface ToolExecutionContext {
  readonly callId: ToolCallId;
  readonly caller: ToolCallCaller;
  readonly abortSignal: AbortSignal;
  readonly acceptRelease: () => AbortSignal; // Declare that the current call responds to steer or manual release and return the release signal
  readonly reportOutput: (delta: string) => void; // Report incremental output during execution
  readonly invokeTool: (call: ToolCallBlock, options?: { readonly abortSignal?: AbortSignal; readonly caller?: ToolCallCaller }) => Promise<ToolResultMessage>; // Invoke a nested child tool call natively
}

type ToolOutput = Promise<readonly ContentBlock[]> | readonly ContentBlock[];

abstract class ToolDefinition extends ExtensibleVariants {
  readonly name: string;
  declaration(): ToolDeclaration; // Declaration visible to the model
  invoke(call: ToolCallBlock, ctx: ToolExecutionContext): ToolOutput | Promise<ToolOutput>; // Parse and execute the call
}

class ZodToolDefinition<TParameters extends ZodType = ZodType> extends ToolDefinition {
  readonly description: string;
  readonly parameters: TParameters;
  readonly execute: (input: z.infer<TParameters>, ctx: ToolExecutionContext) => ToolOutput;
}

class FreeformToolDefinition extends ToolDefinition {
  readonly description: string;
  readonly grammar?: ToolGrammar;
  readonly execute: (input: string, ctx: ToolExecutionContext) => ToolOutput;
}

function functionTool<TParameters extends ZodType>(options: { // Preserves generic inference for execute parameter; equivalent to new ZodToolDefinition<TParameters>(options)
  readonly name: string;
  readonly description: string;
  readonly parameters: TParameters;
  execute(input: z.infer<TParameters>, ctx: ToolExecutionContext): ToolOutput;
}): ToolDefinition;

function freeformTool(options: {
  readonly name: string;
  readonly description: string;
  readonly grammar?: ToolGrammar;
  execute(input: string, ctx: ToolExecutionContext): ToolOutput;
}): ToolDefinition;

// execute returns one result per call in invocation order, including failures
class ToolCallService {
  readonly hooks: ToolCallHooks;
  readonly tools: readonly ToolDefinition[]; // Reactive read-only list preserving registration order
  readonly releasableCallIds: readonly ToolCallId[]; // Running callIds that have called acceptRelease
  readonly releasableCallIdsHost: SyncedValueHost<ToolCallId[]>; // State sync host for releasable callIds
  static deduplicateMessages(messages: readonly Message[]): Message[]; // Deduplicate tool add/remove messages
  static reorderResults(messages: readonly Message[]): Message[]; // Reorder tool result messages by invocation order
  useTool(tool: ToolDefinition): void; // Register tool in current EffectScope
  getToolSignal(tool: ToolDefinition): AbortSignal; // Aborts when this tool registration is removed
  release(callId: ToolCallId): boolean; // Trigger release signal for a running tool call
  reportOutput(callId: ToolCallId, delta: string): void; // Emit streamed tool output delta
  execute(calls: readonly ToolCallBlock[], options?: { readonly abortSignal?: AbortSignal; readonly steerSignal?: AbortSignal; readonly caller?: ToolCallCaller }): Promise<readonly ToolResultMessage[]>;
  executeTool(tool: ToolDefinition, call: ToolCallBlock, options?: { readonly abortSignal?: AbortSignal; readonly steerSignal?: AbortSignal; readonly caller?: ToolCallCaller }): Promise<ToolResultMessage>;
}

// ./setups
const useToolCallBatchDedupHook: () => void; // Attach tool add/remove message deduplication hook
const useToolCallDeclarationsHook: () => void; // Attach tool declaration sync and result reordering hook
const useToolCallExecuteHook: () => void; // Attach tool call execution hook for model output
const useToolCallCompaction: () => void; // Attach standalone tool message folding compaction hook; folds only when prefix changes
const useToolCallContextUsageHook: () => void; // Attach Tools context usage breakdown hook for AddToolMessage/RemoveToolMessage
const useToolCallStateSyncHandlers: () => void; // Register ToolCallStateSyncContract
const useToolCallRpcHandlers: () => void; // Register ToolCallRpcContract

// ./ui
class UiToolCallService {
  readonly releasableCallIds: ComputedRef<readonly ToolCallId[]>; // Manually releasable tool call IDs in current session
  release(callId: ToolCallId): Promise<boolean>; // Release the specified tool call early
  releaseAll(): Promise<number>; // Release all currently releasable tool calls early
}
```
