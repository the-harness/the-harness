```ts
class PtcToolResultMessage extends ToolResultMessage {
  readonly wallTimeMs: number;
  readonly ptcStatus: "ok" | "error" | "timeout" | "aborted";
  readonly ptcError?: string;
}

type PtcLogType = "inspect" | "info" | "warn" | "error";

interface PtcLogEntry {
  readonly type: PtcLogType;
  readonly op: string;
  readonly blocks: readonly ContentBlock[];
}

interface PtcExecutionContext {
  readonly signal: AbortSignal;
  readonly log: (entry: PtcLogEntry) => void;
}

interface PtcNamespace {
  readonly name: string;
  readonly description?: string;
  readonly declarations: string;
  readonly create: (ctx: PtcExecutionContext) => Record<string, unknown>;
}

interface RunCodeInput {
  readonly code: string;
  readonly description: string;
  readonly timeout?: number;
}

class ThePtcService {
  readonly scratchDir: string; // session scratch & spill directory
  renderDescription(): string; // renders static run_code tool description
  runCode(input: RunCodeInput, ctx: ToolExecutionContext): Promise<PtcToolResultMessage>; // runs JS in a serialized isolated node:vm with AST instrumentation and multimodal spill
}

// ./setups
const usePtcServices: () => void; // provides PtcNamespacesService and ThePtcService
const useRunCodeTool: () => void; // registers freeform run_code tool
const usePtcPrepareMessagesHook: () => void; // syncs declaration SystemMessages and exposes only run_code on ModelInput.hooks.build

// ./ui
const PtcToolContribution: Component<{ readonly call: ToolCallBlock; readonly result?: ToolResultMessage; readonly status?: ToolCallStatus; readonly sessionId?: SessionId }>; // tool call card contribution for run_code

// ./workbench
const usePtcWorkbench: () => void; // registers PtcToolContribution into ChatToolCallSlot
```
